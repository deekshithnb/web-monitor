/**
 * Web Monitor kit for Node.js servers (Express, Connect, plain node:http).
 *
 * One file, no dependencies. Copy it into the project and call
 * `startWebMonitor()` once at startup. Off unless WEB_MONITOR_URL is set.
 *
 * - `requestHandler()` traces each request (a "server" span with its route
 *   pattern, status and duration) and makes it the current request, so
 *   errors, logs and `traceUpstream()` calls made while handling it are
 *   linked to its trace.
 * - `errorHandler()` reports errors passed to Express's `next(err)`.
 * - `traceUpstream()` times a call to another service as a child span.
 * - `log.info / warn / error` send log lines; console.warn and console.error
 *   output is sent too unless WEB_MONITOR_CAPTURE_CONSOLE=false.
 * - `traceparent()` returns the current trace for a
 *   <meta name="traceparent"> tag, which links browser errors on a rendered
 *   page to the request that rendered it.
 *
 * Items are sent in batches every 2 seconds; a failed send is dropped so
 * monitoring never affects the app.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";

const FLUSH_INTERVAL_MS = 2000;
const MAX_QUEUE = 2000;
const MAX_BATCH = 300;
const SEND_TIMEOUT_MS = 5000;
const MAX_ATTRIBUTES = 30;
const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

/** @typedef {{ traceId: string, spanId: string, sampled: boolean, route?: string }} TraceContext */

const storage = new AsyncLocalStorage();
const state = { config: null, queue: [], timer: null };

const newId = (bytes) => randomBytes(bytes).toString("hex");
// Query strings can carry tokens or emails; the monitor scrubs again on arrival.
const withoutQuery = (url) => String(url).split(/[?#]/)[0];

function readConfig(options = {}) {
  const base = (options.url ?? process.env.WEB_MONITOR_URL ?? "").trim();
  if (!base) return null;
  const rate = Number(options.traceSampleRate ?? process.env.WEB_MONITOR_TRACE_SAMPLE_RATE ?? 1);
  return {
    endpoint: `${base.replace(/\/$/, "")}/ingest`,
    key: options.key ?? process.env.WEB_MONITOR_KEY,
    app: options.appId ?? process.env.WEB_MONITOR_APP_ID ?? process.env.NEXT_PUBLIC_WEB_MONITOR_APP_ID ?? "unknown",
    env: options.env ?? process.env.WEB_MONITOR_ENV ?? process.env.NODE_ENV ?? "production",
    release: options.release ?? process.env.WEB_MONITOR_RELEASE ?? undefined,
    traceSampleRate: Number.isFinite(rate) ? Math.min(1, Math.max(0, rate)) : 1,
    captureConsole: options.captureConsole ?? process.env.WEB_MONITOR_CAPTURE_CONSOLE !== "false",
  };
}

/**
 * Starts the sender and process-level error reporting. Options override the
 * WEB_MONITOR_* environment variables. Returns false when monitoring is off.
 *
 * @param {{ url?: string, key?: string, appId?: string, env?: string, release?: string,
 *   traceSampleRate?: number, captureConsole?: boolean }} [options]
 */
export function startWebMonitor(options) {
  if (state.config) return true;
  const config = readConfig(options);
  if (!config) return false;
  state.config = config;
  if (config.captureConsole) captureConsole();
  state.timer = setInterval(() => void flush(), FLUSH_INTERVAL_MS);
  state.timer.unref?.();

  process.on("unhandledRejection", (reason) => recordServerError(reason, undefined, { kind: "unhandledRejection" }));
  process.on("uncaughtExceptionMonitor", (error) => recordServerError(error, undefined, { kind: "uncaughtException" }));
  // Send what is still queued when the event loop empties. On SIGTERM, call
  // `await flush()` in your own shutdown handler.
  process.once("beforeExit", () => void flush());
  return true;
}

function enqueue(kind, data, ts = Date.now()) {
  if (!state.config) return;
  if (state.queue.length >= MAX_QUEUE) state.queue.shift();
  state.queue.push({ kind, ts, data });
}

/** Sends queued items now. Resolves when the send finishes or fails. */
export async function flush() {
  const config = state.config;
  if (!config || !state.queue.length) return;
  const events = state.queue.splice(0, MAX_BATCH);
  try {
    await fetch(config.endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(config.key ? { "X-Web-Monitor-Key": config.key } : {}) },
      body: JSON.stringify({ app: config.app, env: config.env, release: config.release, source: "server", events }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
  } catch {
    // Monitoring must never affect the app; the batch is dropped.
  }
}

// ---------------------------------------------------------------------------
// Request tracing

/** @returns {TraceContext | undefined} */
const current = () => storage.getStore();
const recorded = () => {
  const ctx = current();
  return ctx?.sampled ? ctx : undefined;
};

// Continues the caller's trace when the request carries a W3C traceparent
// header (the browser script, another traced service, or a load balancer).
// The sample rate still applies, since browsers mark every request sampled.
function startContext(header) {
  const sampled = () => Math.random() < (state.config?.traceSampleRate ?? 1);
  const m = TRACEPARENT.exec(typeof header === "string" ? header.trim() : "");
  if (m && !/^0+$/.test(m[1])) {
    return { traceId: m[1], parentSpanId: m[2], sampled: (parseInt(m[3], 16) & 1) === 1 && sampled() };
  }
  return { traceId: newId(16), sampled: sampled() };
}

function pickAttributes(attrs) {
  if (!attrs || typeof attrs !== "object") return undefined;
  const out = {};
  for (const [key, value] of Object.entries(attrs)) {
    if (Object.keys(out).length >= MAX_ATTRIBUTES) break;
    if (typeof value === "string") out[key] = /url|target/i.test(key) ? withoutQuery(value) : value.slice(0, 500);
    else if (typeof value === "number" || typeof value === "boolean") out[key] = value;
  }
  return Object.keys(out).length ? out : undefined;
}

function recordSpan(ctx, startedAt, span) {
  enqueue("span", {
    traceId: ctx.traceId,
    route: ctx.route,
    ...span,
    durationMs: Math.round(span.durationMs * 10) / 10,
    attrs: pickAttributes(span.attrs),
  }, startedAt);
}

/**
 * Runs `fn` as one traced request. `requestHandler()` uses it for Express;
 * call it directly for node:http servers:
 * `http.createServer((req, res) => withRequest(req, res, () => app(req, res)))`.
 */
export function withRequest(req, res, fn) {
  if (!state.config) return fn();
  const started = startContext(req.headers?.traceparent);
  const ctx = { traceId: started.traceId, spanId: newId(8), sampled: started.sampled, route: undefined };
  const start = performance.now();
  const startedAt = Date.now();
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    if (!ctx.sampled) return;
    const route = ctx.route ?? routeOf(req);
    ctx.route = route;
    const status = res.statusCode;
    recordSpan(ctx, startedAt, {
      spanId: ctx.spanId,
      parentSpanId: started.parentSpanId,
      name: `${req.method} ${route ?? "(unmatched route)"}`,
      spanKind: "server",
      durationMs: performance.now() - start,
      ok: status < 500,
      httpStatus: status,
      // The visitor closed the connection before the response was sent.
      attrs: { "http.request.method": req.method, "http.route": route, aborted: !res.writableFinished || undefined },
    });
  };
  res.once?.("finish", finish);
  res.once?.("close", finish);
  return storage.run(ctx, fn);
}

// Express sets req.route to the matched route; baseUrl holds the router's
// mount path. The real path is not used: it contains ids.
function routeOf(req) {
  const path = req.route?.path;
  if (typeof path !== "string") return undefined;
  return `${req.baseUrl ?? ""}${path}` || "/";
}

/**
 * Express / Connect middleware that traces each request. Register it before
 * your routes: `app.use(requestHandler())`.
 */
export function requestHandler() {
  return (req, res, next) =>
    withRequest(req, res, () => {
      watchRoute(req);
      next();
    });
}

// Express assigns req.route when a route matches, while req.baseUrl still
// holds the mount path of its router. Both are reset once the router is
// left, before the response finishes, so the pattern is captured then.
function watchRoute(req) {
  const ctx = current();
  if (!ctx) return;
  let value = req.route;
  try {
    Object.defineProperty(req, "route", {
      configurable: true,
      enumerable: true,
      get: () => value,
      set(next) {
        value = next;
        const route = routeOf(req);
        if (route) ctx.route = route;
      },
    });
  } catch {
    // Some other library made req.route read-only; routeOf() is the fallback.
  }
}

/**
 * Express error middleware that reports the error, then passes it on to your
 * own error handling. Register it after your routes: `app.use(errorHandler())`.
 */
export function errorHandler() {
  return (err, req, res, next) => {
    recordServerError(err, current()?.route ?? routeOf(req), { kind: "request", method: req.method });
    next(err);
  };
}

/**
 * Sets the route pattern of the current request, for servers without
 * Express routing: `setRoute("/orders/:id")`.
 */
export function setRoute(route) {
  const ctx = current();
  if (ctx) ctx.route = route;
}

/**
 * Runs `run` as one call to another service, timed as a child span of the
 * current request, e.g. `traceUpstream("Payments: create charge", url, …)`.
 * `run` may call `report()` for failures it handles itself, such as an error
 * in a 200 response; a thrown error is recorded automatically.
 *
 * @template T
 * @param {string} name
 * @param {string} url  only its host is recorded
 * @param {(report: (outcome: { ok: boolean, status?: number, reason?: string, message?: string }) => void) => Promise<T>} run
 * @returns {Promise<T>}
 */
export async function traceUpstream(name, url, run) {
  const parent = recorded();
  if (!parent || !state.config) return run(() => {});
  let host = "";
  try {
    host = new URL(url).host;
  } catch {}
  const spanId = newId(8);
  const start = performance.now();
  const startedAt = Date.now();
  let outcome = { ok: true };
  const report = (o) => (outcome = { ...o });
  // Spans and logs inside `run` belong to this call.
  const ctx = { ...parent, spanId };
  try {
    return await storage.run(ctx, () => run(report));
  } catch (error) {
    if (outcome.ok) outcome = { ok: false, reason: "network", message: errorFields(error).message };
    throw error;
  } finally {
    recordSpan(parent, startedAt, {
      spanId,
      parentSpanId: parent.spanId,
      name: withoutQuery(name),
      spanKind: "client",
      durationMs: performance.now() - start,
      ok: outcome.ok,
      httpStatus: outcome.status,
      upstream: true,
      attrs: {
        "server.address": host,
        "web_monitor.failure_reason": outcome.ok ? undefined : outcome.reason,
        "error.message": outcome.message,
      },
    });
  }
}

/**
 * The current request's trace as a W3C traceparent value, for
 * <meta name="traceparent" content="…"> in server-rendered HTML, or as a
 * header on calls to other traced services. Undefined outside a traced request.
 */
export function traceparent() {
  const ctx = recorded();
  return ctx ? `00-${ctx.traceId}-${ctx.spanId}-01` : undefined;
}

// ---------------------------------------------------------------------------
// Errors and logs

function errorFields(error) {
  if (error instanceof Error) {
    return { name: error.name, message: error.message, stack: error.stack?.split("\n").slice(0, 15).join("\n") };
  }
  return { name: "NonError", message: typeof error === "string" ? error : safeJson(error) };
}

function safeJson(value) {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/**
 * Reports a server error. `route` is the route pattern (`/orders/:id`), not
 * the real path, so errors on different ids group together; it defaults to
 * the current request's route.
 */
export function recordServerError(error, route, details = {}) {
  const { kind, ...attrs } = details;
  const ctx = current();
  const { name, message, stack } = errorFields(error);
  enqueue("error", {
    name,
    message: message.slice(0, 2000),
    stack,
    errorKind: kind,
    route: route ?? ctx?.route,
    traceId: recorded()?.traceId,
    attrs: pickAttributes(attrs),
  });
}

function recordLog(level, message, attrs) {
  const ctx = recorded();
  enqueue("log", {
    level,
    message: String(message).slice(0, 4000),
    route: current()?.route,
    traceId: ctx?.traceId,
    spanId: ctx?.spanId,
    attrs: pickAttributes(attrs),
  });
}

/**
 * Sends a log line, linked to the current request's trace. `attrs` are extra
 * fields shown with the line, e.g. `{ sku, status }`.
 */
export const log = {
  debug: (message, attrs) => recordLog("debug", message, attrs),
  info: (message, attrs) => recordLog("info", message, attrs),
  warn: (message, attrs) => recordLog("warn", message, attrs),
  error: (message, attrs) => recordLog("error", message, attrs),
};

function captureConsole() {
  for (const level of ["warn", "error"]) {
    const original = console[level].bind(console);
    console[level] = (...args) => {
      original(...args);
      try {
        const error = args.find((a) => a instanceof Error);
        const stack = error?.stack?.split("\n").slice(1, 11).join("\n");
        const text = args.map((a) => (typeof a === "string" ? a : a instanceof Error ? `${a.name}: ${a.message}` : safeJson(a))).join(" ");
        recordLog(level, text, stack ? { stack } : undefined);
      } catch {
        // Monitoring must never affect the app.
      }
    };
  }
}
