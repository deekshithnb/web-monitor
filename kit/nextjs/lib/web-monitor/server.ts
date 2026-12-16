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

type ServerEventType = "server-error" | "server-span" | "server-log";

type QueuedEvent = {
  type: ServerEventType;
  url?: string;
  data: Record<string, unknown>;
  /** performance.now() when recorded; converted to a timestamp when sent. */
  at: number;
};

type MonitorState = {
  started: boolean;
  queue: QueuedEvent[];
};

const FLUSH_INTERVAL_MS = 2000;
const MAX_QUEUE = 1000;
const MAX_BATCH = 200;
const SEND_TIMEOUT_MS = 5000;

// Kept on globalThis so dev hot reloads don't start a second sender.
const globalStore = globalThis as typeof globalThis & { __webMonitor?: MonitorState };
const state = (globalStore.__webMonitor ??= { started: false, queue: [] });

export type WebMonitorConfig = NonNullable<ReturnType<typeof readWebMonitorConfig>>;

export function readWebMonitorConfig() {
  const base = process.env.WEB_MONITOR_URL?.trim();
  if (!base) return null;
  return {
    endpoint: `${base.replace(/\/$/, "")}/ingest`,
    key: process.env.WEB_MONITOR_KEY,
    appId: process.env.NEXT_PUBLIC_WEB_MONITOR_APP_ID || "unknown",
    env: process.env.NEXT_PUBLIC_WEB_MONITOR_ENV || process.env.NODE_ENV,
    release: process.env.NEXT_PUBLIC_WEB_MONITOR_RELEASE || undefined,
  };
}

function enqueue(type: ServerEventType, url: string | undefined, data: Record<string, unknown>) {
  if (!state.started) return;
  if (state.queue.length >= MAX_QUEUE) state.queue.shift();
  state.queue.push({ type, url, data, at: performance.now() });
}

async function flush(config: WebMonitorConfig) {
  if (!state.queue.length) return;
  const batch = state.queue.splice(0, MAX_BATCH);
  const nowMs = Date.now();
  const nowPerf = performance.now();
  const events = batch.map((e) => ({
    type: e.type,
    appId: config.appId,
    env: config.env,
    release: config.release,
    url: e.url,
    ts: Math.round(nowMs - (nowPerf - e.at)),
    data: e.data,
  }));
  try {
    await fetch(config.endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(config.key ? { "X-Web-Monitor-Key": config.key } : {}),
      },
      body: JSON.stringify(events),
      cache: "no-store",
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
  } catch {
    // Monitoring must never affect the site; drop the batch.
  }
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
