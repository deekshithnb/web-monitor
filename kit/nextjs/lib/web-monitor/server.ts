/**
 * Web Monitor kit for Next.js: server errors, logs and calls to other services.
 *
 * Off unless WEB_MONITOR_URL is set. `startWebMonitor()` (called from
 * instrumentation.ts) starts a background sender; until then, and during
 * `next build`, every record call is a no-op.
 *
 * Record calls only push to an in-memory queue and read `performance.now()`.
 * They never call `Date.now()` or do I/O, so they are safe inside renders and
 * 'use cache' functions (cacheComponents rejects current-time reads during
 * prerender). The sender, started outside any request, stamps wall-clock
 * time and posts batches.
 *
 * Request traces come from OpenTelemetry (./tracing.ts). `traceUpstream()`
 * adds a span for each call to another service, and server errors and logs
 * carry the trace id so the dashboard can link them to their request.
 *
 * Server `console.warn` and `console.error` output is sent as log lines
 * unless WEB_MONITOR_CAPTURE_CONSOLE=false.
 */

import { isSpanContextValid, SpanKind, SpanStatusCode, trace, TraceFlags } from "@opentelemetry/api";
import { featureOn, noteDropped, takeMetricItems } from "./metrics";
import { webMonitorSettings } from "./settings";

type ServerEventType = "server-error" | "server-span" | "server-log";

type QueuedEvent = {
  type: ServerEventType;
  url?: string;
  data: Record<string, unknown>;
  /** performance.now() when recorded; converted to a timestamp when sent. */
  at: number;
};

/** The outcome of the last batch sent to the monitor, for the status route. */
type SendResult = { at: number; ok: boolean; status?: number; error?: string };

type MonitorState = {
  started: boolean;
  queue: QueuedEvent[];
  config?: WebMonitorConfig;
  tracing?: boolean;
  lastSend?: SendResult;
  sends?: number;
  /** Sends under way, capped so a slow monitor cannot pile up requests. */
  inflight?: number;
  /** The monitor said it accepts gzip bodies (X-Web-Monitor-Accept). */
  gzip?: boolean;
};

const FLUSH_INTERVAL_MS = 2000;
const MAX_QUEUE = 1000;
const MAX_BATCH = 200;
// A monitor that is just starting can take a few seconds; giving up too soon
// would only send the same batch again while the first copy is being written.
const SEND_TIMEOUT_MS = 8000;
const MAX_INFLIGHT = 3;
const RETRIES = 2;
const GZIP_FROM_BYTES = 4096;
/** The batch format sent; the monitor reads older and newer ones alike. */
export const SCHEMA_VERSION = 2;
export const SDK = "web-monitor-next/2.0.0";

// Kept on globalThis so dev hot reloads don't start a second sender.
const globalStore = globalThis as typeof globalThis & { __webMonitor?: MonitorState };
const state = (globalStore.__webMonitor ??= { started: false, queue: [] });

export type WebMonitorConfig = NonNullable<ReturnType<typeof readWebMonitorConfig>>;

export function readWebMonitorConfig() {
  const { url, key, appId, env, release } = webMonitorSettings();
  if (!url) return null;
  return { endpoint: `${url}/ingest`, key, appId: appId || "unknown", env, release };
}

function enqueue(type: ServerEventType, url: string | undefined, data: Record<string, unknown>) {
  if (!state.started) return;
  if (state.queue.length >= MAX_QUEUE) {
    state.queue.shift();
    noteDropped("queue");
  }
  state.queue.push({ type, url, data, at: performance.now() });
}

type Hooks = { beforeFlush?: () => void };
const hookStore = globalThis as typeof globalThis & {
  __webMonitorHooks?: Hooks;
  __webMonitorHealth?: { queue: Record<string, unknown>[]; sender: Record<string, unknown> };
};

/** Lets health.ts take a sample before a send without this file importing Node-only modules. */
export function setHooks(hooks: Hooks) {
  hookStore.__webMonitorHooks = { ...hookStore.__webMonitorHooks, ...hooks };
}

async function flush(config: WebMonitorConfig) {
  if ((state.inflight ?? 0) >= MAX_INFLIGHT) return;
  try {
    hookStore.__webMonitorHooks?.beforeFlush?.();
  } catch {}
  const batch = state.queue.splice(0, MAX_BATCH);
  const nowMs = Date.now();
  const nowPerf = performance.now();
  const health = hookStore.__webMonitorHealth?.queue.splice(0) ?? [];
  const events: Record<string, unknown>[] = [
    ...batch.map((e) => ({
      type: e.type,
      appId: config.appId,
      env: config.env,
      release: config.release,
      url: e.url,
      ts: Math.round(nowMs - (nowPerf - e.at)),
      data: e.data,
    })),
    ...takeMetricItems(),
    ...health,
  ];
  if (!events.length) return;
  await sendToMonitor(config, { app: config.appId, env: config.env, release: config.release, source: "server", events }, events.length);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const retryable = (status: number) => status === 408 || status === 429 || status >= 500;

/**
 * Sends one batch with a batch id (so the monitor can ignore a repeat), the
 * schema version, and gzip once the monitor has said it accepts it. Network
 * errors, timeouts, 408, 429 and 5xx are retried twice with exponential
 * backoff and jitter; other 4xx answers mean the batch itself is unusable,
 * so it is dropped at once. Never throws. Resolves to whether it arrived.
 */
export async function sendToMonitor(config: WebMonitorConfig, payload: Record<string, unknown> & { events: unknown[] }, count: number) {
  state.inflight = (state.inflight ?? 0) + 1;
  const started = Date.now();
  try {
    const json = JSON.stringify({ schema: SCHEMA_VERSION, batchId: globalThis.crypto?.randomUUID?.(), sdk: SDK, ...payload });
    let body: string | Uint8Array = json;
    const headers: Record<string, string> = { "Content-Type": "application/json", ...(config.key ? { "X-Web-Monitor-Key": config.key } : {}) };
    if (state.gzip && json.length >= GZIP_FROM_BYTES) {
      try {
        const { gzipSync } = await import("node:zlib");
        body = new Uint8Array(gzipSync(json));
        headers["Content-Encoding"] = "gzip";
      } catch {
        body = json;
      }
    }
    for (let attempt = 0; attempt <= RETRIES; attempt++) {
      if (attempt) await sleep(300 * 3 ** (attempt - 1) * (0.5 + Math.random()));
      try {
        const res = await fetch(config.endpoint, {
          method: "POST",
          headers,
          body: body as BodyInit,
          cache: "no-store",
          signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
        });
        noteSend(res.status);
        if (res.headers.get("x-web-monitor-accept")?.includes("gzip")) state.gzip = true;
        if (res.ok) {
          noteSenderFigures(Date.now() - started, typeof body === "string" ? body.length : body.byteLength);
          return true;
        }
        if (!retryable(res.status)) {
          noteDropped("rejected", count);
          return false;
        }
      } catch (error) {
        // Monitoring must never affect the site.
        noteSend(undefined, error);
      }
    }
    noteDropped("retries", count);
    return false;
  } catch {
    return false;
  } finally {
    state.inflight = Math.max(0, (state.inflight ?? 1) - 1);
  }
}

function noteSenderFigures(sendMs: number, bytes: number) {
  const sender = hookStore.__webMonitorHealth?.sender;
  if (sender) Object.assign(sender, { sendMs, bytes, queued: state.queue.length });
}

/** Records how a send to the monitor went: its HTTP status, or the error that stopped it. */
export function noteSend(status: number | undefined, error?: unknown) {
  state.sends = (state.sends ?? 0) + 1;
  state.lastSend = {
    at: Date.now(),
    ok: status !== undefined && status < 300,
    status,
    error: error === undefined ? undefined : error instanceof Error ? error.name : "Error",
  };
}

/** Sends whatever is queued now, rather than at the next interval. */
export function flushNow(): Promise<void> {
  return state.config ? flush(state.config) : Promise.resolve();
}

/**
 * Serverless hosts freeze or stop the server once a response is sent, so a
 * timer may never fire: there, each request's data is sent when it ends.
 * WEB_MONITOR_FLUSH=request or =interval overrides the detection.
 */
export function flushesPerRequest() {
  const mode = process.env.WEB_MONITOR_FLUSH;
  if (mode === "request" || mode === "interval") return mode === "request";
  return Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.VERCEL || process.env.NETLIFY);
}

/**
 * The host's `waitUntil` for the current request, which keeps a serverless
 * function running until a promise settles. Next.js exposes it when the host
 * provides one; undefined elsewhere. Call inside a request.
 */
export function requestWaitUntil(): ((promise: Promise<unknown>) => void) | undefined {
  type Ctx = { get?: () => { waitUntil?: (p: Promise<unknown>) => void } | undefined };
  const ctx = (globalThis as Record<symbol, Ctx | undefined>)[Symbol.for("@next/request-context")]?.get?.();
  const waitUntil = ctx?.waitUntil;
  return typeof waitUntil === "function" ? (p) => waitUntil.call(ctx, p) : undefined;
}

/** Marks request tracing as running, for the status route. */
export function noteTracingStarted() {
  state.tracing = true;
}

/**
 * Whether monitoring runs on this server and how the last send went, for
 * GET /api/web-monitor/status. No URLs, keys or telemetry: settings are
 * reported only as set or not set.
 */
export function webMonitorStatus() {
  const last = state.lastSend;
  return {
    configured: Boolean(readWebMonitorConfig()),
    keySet: Boolean(process.env.WEB_MONITOR_KEY),
    started: state.started,
    tracing: Boolean(state.tracing),
    runtime: process.env.NEXT_RUNTIME || "nodejs",
    flush: flushesPerRequest() ? "per request" : "every 2 seconds",
    keepAlive: Boolean(requestWaitUntil()),
    features: {
      routes: featureOn("routes") && Boolean((globalThis as { __webMonitorResponses?: boolean }).__webMonitorResponses),
      health: featureOn("health") && Boolean(hookStore.__webMonitorHealth),
      actions: featureOn("actions"),
      events: featureOn("events"),
    },
    gzip: Boolean(state.gzip),
    inflight: state.inflight ?? 0,
    queued: state.queue.length,
    sends: state.sends ?? 0,
    lastSend: last
      ? { secondsAgo: Math.round((Date.now() - last.at) / 1000), ok: last.ok, status: last.status, error: last.error }
      : null,
  };
}

/**
 * Starts the background sender and reports unhandled rejections and uncaught
 * exceptions. Call once from instrumentation `register()`.
 */
export function startWebMonitor(): boolean {
  const config = readWebMonitorConfig();
  if (!config || state.started) return state.started;
  if (process.env.NEXT_PHASE === "phase-production-build") return false;
  state.started = true;
  state.config = config;
  if (process.env.WEB_MONITOR_CAPTURE_CONSOLE !== "false") captureConsole();
  // Here rather than in instrumentation.ts, which Next.js also compiles for
  // the Edge runtime and would warn about process.on.
  process.on("unhandledRejection", (reason) => recordServerError(reason, "/", { kind: "unhandledRejection" }));
  process.on("uncaughtExceptionMonitor", (error) => recordServerError(error, "/", { kind: "uncaughtException" }));
  const timer = setInterval(() => void flush(config), FLUSH_INTERVAL_MS);
  timer.unref?.();
  return true;
}

function errorFields(error: unknown) {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
      stack: error.stack?.split("\n").slice(0, 15).join("\n"),
      digest: (error as Error & { digest?: string }).digest,
    };
  }
  return { name: "NonError", message: String(error) };
}

// The current request's trace and span, if that trace is recorded: without
// tracing the active span has an all-zero id, and with sampling most
// requests are not recorded.
function activeTrace() {
  const span = trace.getActiveSpan()?.spanContext();
  const recorded = span && isSpanContextValid(span) && (span.traceFlags & TraceFlags.SAMPLED) !== 0;
  return recorded ? { traceId: span.traceId, spanId: span.spanId } : {};
}

/**
 * Reports a server error. `route` is the route pattern (`/products/[slug]`),
 * not the real path, so errors on different ids group together.
 */
export function recordServerError(error: unknown, route: string, details: Record<string, unknown> = {}) {
  enqueue("server-error", route, { ...errorFields(error), traceId: activeTrace().traceId, ...details });
}

type LogLevel = "debug" | "info" | "warn" | "error";
type LogAttributes = Record<string, string | number | boolean | null | undefined>;

function recordLog(level: LogLevel, message: string, attrs?: LogAttributes) {
  enqueue("server-log", undefined, { level, message: message.slice(0, 4000), ...activeTrace(), attrs });
}

/**
 * Sends a log line to the web monitor, linked to the current request's trace.
 * `attrs` are extra fields shown with the line, e.g. `{ sku, status }`; the
 * monitor removes emails, card numbers and URL query strings.
 */
export const log = {
  debug: (message: string, attrs?: LogAttributes) => recordLog("debug", message, attrs),
  info: (message: string, attrs?: LogAttributes) => recordLog("info", message, attrs),
  warn: (message: string, attrs?: LogAttributes) => recordLog("warn", message, attrs),
  error: (message: string, attrs?: LogAttributes) => recordLog("error", message, attrs),
};

function formatConsoleArg(arg: unknown) {
  if (typeof arg === "string") return arg;
  if (arg instanceof Error) return `${arg.name}: ${arg.message}`;
  try {
    return JSON.stringify(arg) ?? String(arg);
  } catch {
    return String(arg);
  }
}

// Also sends server console.warn / console.error output (including what
// Next.js and libraries print). The original console still prints as before.
// In development Next.js echoes browser console errors to the terminal as
// "[browser] …"; the browser script reports those already.
function captureConsole() {
  for (const level of ["warn", "error"] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      original(...args);
      if (typeof args[0] === "string" && args[0].startsWith("[browser]")) return;
      try {
        const error = args.find((a): a is Error => a instanceof Error);
        const stack = error?.stack?.split("\n").slice(1, 11).join("\n");
        recordLog(level, args.map(formatConsoleArg).join(" "), stack ? { stack } : undefined);
      } catch {
        // Monitoring must never affect the site.
      }
    };
  }
}

export type UpstreamOutcome = {
  ok: boolean;
  status?: number;
  /** Short failure category, e.g. "timeout" or "graphql". */
  reason?: string;
  message?: string;
};

const tracer = trace.getTracer("web-monitor");

/**
 * Runs `run` inside a span for one call to another service, e.g.
 * "Payments: create charge". Spans started inside (such as Next.js's own
 * fetch span) become its children. `run` may call `report()` for failures it
 * handles itself, such as an error in a 200 response; a thrown error is
 * recorded automatically. Without tracing set up, this just runs `run`.
 */
export function traceUpstream<T>(
  name: string,
  url: string,
  run: (report: (outcome: UpstreamOutcome) => void) => Promise<T>,
): Promise<T> {
  let host = "";
  try {
    host = new URL(url).host;
  } catch {}
  return tracer.startActiveSpan(
    name,
    { kind: SpanKind.CLIENT, attributes: { "web_monitor.upstream": true, "server.address": host } },
    async (span) => {
      let reported = false;
      const report = (outcome: UpstreamOutcome) => {
        reported = true;
        if (outcome.status !== undefined) span.setAttribute("http.response.status_code", outcome.status);
        if (outcome.reason) span.setAttribute("web_monitor.failure_reason", outcome.reason);
        if (!outcome.ok) span.setStatus({ code: SpanStatusCode.ERROR, message: outcome.message?.slice(0, 500) });
      };
      try {
        return await run(report);
      } catch (error) {
        if (!reported) report({ ok: false, reason: "network", message: errorFields(error).message });
        throw error;
      } finally {
        span.end();
      }
    },
  );
}

/**
 * The current request's trace as a W3C `traceparent` value, for the
 * <meta name="traceparent"> tag that links browser errors to this request.
 * Undefined when the request is not traced.
 */
export function currentTraceparent() {
  const { traceId, spanId } = activeTrace();
  return traceId ? `00-${traceId}-${spanId}-01` : undefined;
}
