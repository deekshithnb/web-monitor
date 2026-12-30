/**
 * Web Monitor kit for Next.js: caching headers, size and timing per route.
 *
 * Wraps Node's ServerResponse (writeHead, write, end) to note, for each page
 * or data response: the route pattern Next.js matched (from the request's
 * span), status, Cache-Control and x-nextjs-cache headers, bytes sent, time to
 * first byte and total time. Header values are reduced to counts; no URL,
 * query string, header value or body is kept. Static files, the monitor's own
 * routes and server action posts are skipped. Every step fails open, and
 * WEB_MONITOR_ROUTE_METRICS=false turns it off. Node.js runtime only.
 */

import { ServerResponse } from "node:http";
import { trace } from "@opentelemetry/api";
import { featureOn, normaliseRoute, recordRoute, type RouteSample } from "./metrics";
import { flushesPerRequest, flushNow, requestWaitUntil } from "./server";

type Pending = {
  /** Headers passed straight to writeHead(), which getHeader() does not see. */
  headers?: Record<string, string>;
  start: number;
  firstByte?: number;
  bytes: number;
  traceId?: string;
  waitUntil?: (promise: Promise<unknown>) => void;
};

type SpanLike = { startTime?: [number, number]; attributes?: Record<string, unknown> };

const store = globalThis as typeof globalThis & {
  __webMonitorResponses?: boolean;
  /** Called by tracing.ts when a request span ends, with its attributes (the route pattern is set last). */
  __webMonitorRequestEnded?: (traceId: string, attributes: Record<string, unknown>) => void;
  /** Request spans by trace id, kept by tracing.ts while requests run. */
  __webMonitorServerSpans?: Map<string, SpanLike>;
  /** Trace ids whose request span has ended, so a late response sends on its own. */
  __webMonitorEndedTraces?: Set<string>;
  __webMonitorWarm?: boolean;
};

const STATIC_PATH = /^\/(?:_next\/(?:static|image)|api\/web-monitor\/|favicon\.ico|robots\.txt|sitemap)|\.(?:js|css|map|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|txt|xml)$/i;
const now = () => performance.timeOrigin + performance.now();
const hrToMs = (t: [number, number]) => t[0] * 1000 + t[1] / 1e6;

const pending = new WeakMap<ServerResponse, Pending>();

// Next.js names the route on the request span when the span ends, which is
// usually just after the response finished. A finished response waits here
// (by trace id) for its span's end, at most a few seconds, then is recorded
// under its path with ids grouped.
const WAIT_MS = 5000;
const MAX_WAITING = 1000;
type Waiting = { sample: Omit<RouteSample, "route" | "named">; path: string; timer: ReturnType<typeof setTimeout> };
const waiting = new Map<string, Waiting>();

const routeFrom = (attributes: Record<string, unknown> | undefined) => {
  const named = attributes?.["next.route"] ?? attributes?.["http.route"];
  return typeof named === "string" && named ? named : undefined;
};

function requestEnded(traceId: string, attributes: Record<string, unknown>) {
  const w = waiting.get(traceId);
  if (!w) return;
  waiting.delete(traceId);
  clearTimeout(w.timer);
  const route = routeFrom(attributes);
  recordRoute({ ...w.sample, route: route ?? normaliseRoute(w.path), named: Boolean(route) });
}

function track(res: ServerResponse): Pending | undefined {
  let p = pending.get(res);
  if (p) return p;
  const path = res.req?.url ?? "";
  if (STATIC_PATH.test(path.split("?")[0]) || res.req?.headers["next-action"]) return undefined;
  const traceId = trace.getActiveSpan()?.spanContext().traceId;
  const span = traceId ? store.__webMonitorServerSpans?.get(traceId) : undefined;
  p = { start: span?.startTime ? hrToMs(span.startTime) : now(), bytes: 0, traceId, waitUntil: requestWaitUntil() };
  pending.set(res, p);
  res.once("finish", () => finish(res, p!));
  return p;
}

function size(chunk: unknown, encoding?: unknown) {
  if (typeof chunk === "string") return Buffer.byteLength(chunk, typeof encoding === "string" ? (encoding as BufferEncoding) : "utf8");
  if (chunk instanceof Uint8Array) return chunk.byteLength;
  return 0;
}

function variantOf(contentType: string): RouteSample["variant"] | undefined {
  if (contentType.includes("text/html")) return "document";
  if (contentType.includes("text/x-component")) return "data";
  if (contentType.includes("application/json")) return "api";
  return undefined;
}

const WANTED = new Set(["content-type", "cache-control", "x-nextjs-cache", "content-encoding"]);

/** The few headers needed, from writeHead's object or flat [name, value, …] array. */
function headersFrom(args: unknown[]) {
  const raw = args.find((a, i) => i > 0 && a && typeof a === "object");
  const out: Record<string, string> = {};
  const add = (k: unknown, v: unknown) => {
    const name = String(k).toLowerCase();
    if (WANTED.has(name) && v !== undefined) out[name] = Array.isArray(v) ? v.join(", ") : String(v);
  };
  if (Array.isArray(raw)) for (let i = 0; i + 1 < raw.length; i += 2) add(raw[i], raw[i + 1]);
  else if (raw) for (const [k, v] of Object.entries(raw)) add(k, v);
  return out;
}

function header(res: ServerResponse, name: string, p?: Pending) {
  const v = res.getHeader(name);
  if (v !== undefined) return Array.isArray(v) ? v.join(", ") : String(v);
  return p?.headers?.[name];
}

function finish(res: ServerResponse, p: Pending) {
  try {
    const variant = variantOf(header(res, "content-type", p) ?? "");
    if (!variant) return;
    const span = p.traceId ? store.__webMonitorServerSpans?.get(p.traceId) : undefined;
    const path = res.req?.url ?? "/";
    const end = now();
    const cold = !store.__webMonitorWarm;
    store.__webMonitorWarm = true;
    const sample: Omit<RouteSample, "route" | "named"> = {
      variant,
      status: res.statusCode,
      cacheControl: header(res, "cache-control", p),
      nextCache: header(res, "x-nextjs-cache", p),
      bytes: p.bytes,
      ttfbMs: p.firstByte !== undefined ? Math.max(0, p.firstByte - p.start) : undefined,
      durationMs: Math.max(0, end - p.start),
      cold,
      compressed: Boolean(header(res, "content-encoding", p)),
    };
    const named = routeFrom(span?.attributes);
    const ended = p.traceId ? store.__webMonitorEndedTraces?.has(p.traceId) : false;
    if (!named && span && p.traceId && !ended && waiting.size < MAX_WAITING) {
      const traceId = p.traceId;
      const timer = setTimeout(() => {
        const w = waiting.get(traceId);
        waiting.delete(traceId);
        if (w) recordRoute({ ...w.sample, route: normaliseRoute(w.path), named: false });
      }, WAIT_MS);
      timer.unref?.();
      waiting.set(traceId, { sample, path, timer });
      return;
    }
    recordRoute({ ...sample, route: named ?? normaliseRoute(path), named: Boolean(named) });
    // The request's spans were already sent: on serverless hosts send this on its own.
    if (p.traceId && store.__webMonitorEndedTraces?.has(p.traceId) && flushesPerRequest()) {
      store.__webMonitorEndedTraces.delete(p.traceId);
      const send = flushNow().catch(() => undefined);
      p.waitUntil?.(send);
    }
  } catch {
    // Monitoring must never affect the site.
  }
}

/** Starts noting responses; call once from instrumentation register(). Returns whether it is on. */
export function startResponseMetrics() {
  if (store.__webMonitorResponses || !featureOn("routes")) return Boolean(store.__webMonitorResponses);
  store.__webMonitorResponses = true;
  store.__webMonitorRequestEnded = requestEnded;
  const proto = ServerResponse.prototype;
  const writeHead = proto.writeHead;
  const write = proto.write;
  const end = proto.end;

  proto.writeHead = function (this: ServerResponse, ...args: Parameters<ServerResponse["writeHead"]>) {
    try {
      const p = track(this);
      if (p) {
        p.firstByte ??= now();
        p.headers = { ...p.headers, ...headersFrom(args) };
      }
    } catch {}
    return writeHead.apply(this, args);
  } as ServerResponse["writeHead"];

  proto.write = function (this: ServerResponse, chunk: unknown, ...rest: unknown[]) {
    try {
      const p = track(this);
      if (p) {
        p.firstByte ??= now();
        p.bytes += size(chunk, rest[0]);
      }
    } catch {}
    return (write as (...a: unknown[]) => boolean).call(this, chunk, ...rest);
  } as ServerResponse["write"];

  proto.end = function (this: ServerResponse, chunk?: unknown, ...rest: unknown[]) {
    try {
      const p = track(this);
      if (p) {
        p.firstByte ??= now();
        if (typeof chunk !== "function") p.bytes += size(chunk, rest[0]);
      }
    } catch {}
    return (end as (...a: unknown[]) => ServerResponse).call(this, chunk, ...rest);
  } as ServerResponse["end"];
  return true;
}
