# Connecting an App to Web Monitor

This guide adds monitoring to a website or backend: browser performance and errors, server errors, and the timing of calls to other services (APIs, databases, CMS, commerce back ends).

| Your app is | Follow |
| --- | --- |
| A Next.js App Router site | [§2 Next.js](#2-nextjs-app-router) (browser and server) |
| Any other website (HTML, React SPA, Vue, …) | [§3 Other websites](#3-other-websites) |
| A Node.js backend (Express, Fastify, …) | [§4 Node.js backends](#4-nodejs-backends) |
| Another language | [§5 Any backend](#5-any-backend-http) |

Then [check that data arrives](#6-check-that-it-works).

> **One app per dashboard, for now.** Lean v1 is built for one site ([ADR-0010](architecture/decisions/0010-lean-v1-scope.md)). Every app's data is stored with its app ID, but the dashboard does not filter by app yet, so a second app's numbers are mixed into the same Overview. Before connecting a second production app, either run a second web-monitor deployment with its own database (`MONGODB_DB`), or add an app filter to the dashboard first.

## 1. Before you start

Each project runs its own web-monitor. If yours is not running yet, deploy it first with the [deploy guide](deploy.md). You need from that deployment:

| Value | Where it comes from |
| --- | --- |
| Monitor URL | The deployment's address, for example `https://web-monitor-iota.vercel.app`. No path at the end |
| Ingest key | The deployment's `INGEST_KEY` environment variable. Treat it like a password |

Choose for your app:

| Value | Rules |
| --- | --- |
| App ID | Short and stable, for example `shop-frontend`. Up to 100 characters |
| Environment | `production`, `staging`, `development`, … Shown as a filter on the dashboard |
| Release | Optional. A version or commit hash, shown next to errors |

**Keep the ingest key on the server.** Anyone with the key can write data to the monitor. The integrations below send browser data through your own server, which adds the key, so the key never appears in page source. This also keeps your Content-Security-Policy unchanged, because the browser talks only to your own domain.

**Privacy.** The monitor removes emails, card numbers, auth tokens and URL query strings before storing anything. Still, load the browser script only after the visitor allows analytics cookies if your site has a consent banner.

## 2. Next.js (App Router)

Five pieces. File paths assume the project root; adjust if you use `src/`.

### 2.1 Environment variables

```env
WEB_MONITOR_URL=https://web-monitor-iota.vercel.app   # empty = monitoring off
WEB_MONITOR_KEY=                                      # the monitor's INGEST_KEY (server only)
NEXT_PUBLIC_WEB_MONITOR_APP_ID=shop-frontend          # empty = no browser monitoring
NEXT_PUBLIC_WEB_MONITOR_ENV=production                # defaults to NODE_ENV
NEXT_PUBLIC_WEB_MONITOR_RELEASE=                      # optional, e.g. a commit hash
WEB_MONITOR_TRACE_SAMPLE_RATE=                        # optional, 0–1 share of requests traced; default 1
WEB_MONITOR_CAPTURE_CONSOLE=                          # optional; false = don't send server console.warn/error
```

`WEB_MONITOR_KEY` must **not** start with `NEXT_PUBLIC_`, or Next.js puts it in the browser bundle.

### 2.2 Serve the browser script from your domain

In `next.config.ts`, add a rewrite (merge it with any rewrites you already have):

```ts
async rewrites() {
  const webMonitorUrl = process.env.WEB_MONITOR_URL?.trim();
  if (!webMonitorUrl) return [];
  return [
    {
      source: "/api/web-monitor/monitor.js",
      destination: `${webMonitorUrl.replace(/\/$/, "")}/monitor.js`,
    },
  ];
},
```

### 2.3 Forward browser data with the key

`app/api/web-monitor/ingest/route.ts`:

```ts
import { NextResponse, type NextRequest } from "next/server";

const MAX_BODY_BYTES = 256 * 1024;
const FORWARD_TIMEOUT_MS = 5000;

const noContent = () => new NextResponse(null, { status: 204 });

/**
 * Forwards browser telemetry to the web monitor. Same-origin, so the CSP's
 * 'self' covers it, and the ingest key is added here so it never reaches the
 * browser. A no-op when WEB_MONITOR_URL is not set.
 */
export async function POST(req: NextRequest) {
  const base = process.env.WEB_MONITOR_URL?.trim();
  if (!base) return noContent();

  if (Number(req.headers.get("content-length")) > MAX_BODY_BYTES) {
    return new NextResponse(null, { status: 413 });
  }
  const body = await req.text();
  if (body.length > MAX_BODY_BYTES) {
    return new NextResponse(null, { status: 413 });
  }

  const key = process.env.WEB_MONITOR_KEY;
  try {
    await fetch(`${base.replace(/\/$/, "")}/ingest`, {
      method: "POST",
      headers: {
        "Content-Type": "text/plain",
        ...(key ? { "X-Web-Monitor-Key": key } : {}),
      },
      body,
      cache: "no-store",
      signal: AbortSignal.timeout(FORWARD_TIMEOUT_MS),
    });
  } catch {
    // Telemetry is best-effort; never surface monitor outages to visitors.
  }
  return noContent();
}
```

If your site has middleware or `proxy.ts` that requires login or rewrites `/api/*`, let `/api/web-monitor/*` through unchanged.

### 2.4 Load the script in the browser

In the root layout, or wherever your analytics scripts are mounted after consent:

```tsx
import Script from "next/script";

const WEB_MONITOR_APP_ID = process.env.NEXT_PUBLIC_WEB_MONITOR_APP_ID;

// Inside the component; `analyticsAllowed` comes from your consent banner.
{analyticsAllowed && WEB_MONITOR_APP_ID ? (
  <Script
    id="web-monitor"
    src="/api/web-monitor/monitor.js"
    strategy="afterInteractive"
    data-endpoint="/api/web-monitor/ingest"
    data-app-id={WEB_MONITOR_APP_ID}
    data-env={process.env.NEXT_PUBLIC_WEB_MONITOR_ENV || process.env.NODE_ENV}
    data-release={process.env.NEXT_PUBLIC_WEB_MONITOR_RELEASE}
  />
) : null}
```

- Use `next/script`. A plain `<script>` tag added from a client component never runs.
- If your CSP uses nonces, pass `nonce={nonce}` as you do for your other scripts.
- Mount it in one place only. The script also protects itself against loading twice.

### 2.5 Server errors, logs, request traces and upstream calls

Install the OpenTelemetry packages (they record a trace for every request):

```bash
npm install @opentelemetry/api@^1.9.1 @opentelemetry/sdk-trace@^2.11.0 @opentelemetry/context-async-hooks@^2.11.0
```

Next.js creates the request, render and `fetch` spans itself once a tracer is registered; the files below register one and send the spans to the monitor.

`lib/observability/webMonitor.ts`: server errors and log lines (with the trace id of their request), and `traceUpstream()` for calls to other services.

```ts
/**
 * Server-side client for the in-house web monitor.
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
 * adds a span for each call to another service, and server errors carry the
 * trace id so the dashboard can link an error to its request.
 *
 * Logs: `log.info / log.warn / log.error` send a log line tagged with the
 * current request's trace. Server `console.warn` and `console.error` output
 * is sent the same way unless WEB_MONITOR_CAPTURE_CONSOLE=false.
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
const globalStore = globalThis as typeof globalThis & {
  __webMonitor?: MonitorState;
};
const state = (globalStore.__webMonitor ??= { started: false, queue: [] });

export function readWebMonitorConfig() {
  const base = process.env.WEB_MONITOR_URL?.trim();
  if (!base) return null;
  return {
    endpoint: `${base.replace(/\/$/, "")}/ingest`,
    key: process.env.WEB_MONITOR_KEY,
    appId: process.env.NEXT_PUBLIC_WEB_MONITOR_APP_ID || "unknown-app",
    env: process.env.NEXT_PUBLIC_WEB_MONITOR_ENV || process.env.NODE_ENV,
    release: process.env.NEXT_PUBLIC_WEB_MONITOR_RELEASE,
  };
}

function enqueue(type: ServerEventType, url: string | undefined, data: Record<string, unknown>) {
  if (!state.started) return;
  if (state.queue.length >= MAX_QUEUE) state.queue.shift();
  state.queue.push({ type, url, data, at: performance.now() });
}

async function flush(config: NonNullable<ReturnType<typeof readWebMonitorConfig>>) {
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

/** Starts the background sender. Call once from instrumentation `register()`. */
export function startWebMonitor(): boolean {
  const config = readWebMonitorConfig();
  if (!config || state.started) return state.started;
  if (process.env.NEXT_PHASE === "phase-production-build") return false;
  state.started = true;
  if (process.env.WEB_MONITOR_CAPTURE_CONSOLE !== "false") captureConsole();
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

export function recordServerError(
  error: unknown,
  url: string,
  details: Record<string, unknown> = {},
) {
  enqueue("server-error", url, { ...errorFields(error), traceId: activeTrace().traceId, ...details });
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
function captureConsole() {
  for (const level of ["warn", "error"] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      original(...args);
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

export type UpstreamCall = {
  /** Readable call name, e.g. "Megamenu" or "GraphQL request: getCart". */
  name: string;
  /** Request URL; only its host is recorded. */
  url: string;
  durationMs: number;
  ok: boolean;
  status?: number;
  reason?: string;
  message?: string;
};

export function recordUpstreamCall({ url, durationMs, ...rest }: UpstreamCall) {
  let host = "";
  try {
    host = new URL(url).host;
  } catch {}
  enqueue("server-span", "/", {
    ...rest,
    host,
    durationMs: Math.round(durationMs),
  });
}

export type UpstreamOutcome = Pick<UpstreamCall, "ok" | "status" | "reason" | "message">;

const tracer = trace.getTracer("web-monitor");

/**
 * Runs `run` inside a span for one call to another service, e.g.
 * "Magento: getCart". Spans started inside (such as Next.js's own fetch span)
 * become its children. `run` may call `report()` for failures it handles
 * itself, such as a GraphQL error in a 200 response; a thrown error is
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
```

`lib/observability/tracing.ts`: registers the tracer and sends finished spans in batches. To keep storage small it sends only requests, calls to other services, failures and internal steps of 5 ms or more, and it never sends the monitor's own traffic.

```ts
/**
 * Request tracing for the web monitor, Node.js runtime only.
 *
 * Registering an OpenTelemetry tracer provider makes Next.js record a span
 * for every request, render and fetch. This file adds an exporter that sends
 * finished spans to the web monitor in batches. Started from
 * instrumentation.ts; off unless WEB_MONITOR_URL is set and never during
 * `next build`.
 *
 * To keep storage small, only these spans are sent: requests, calls to other
 * services, failures, and internal steps that take at least MIN_INTERNAL_MS.
 * WEB_MONITOR_TRACE_SAMPLE_RATE (0–1, default 1) records only that share of
 * requests, for busy sites.
 */

import { context, SpanKind, SpanStatusCode, trace, type Attributes, type HrTime } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import {
  BatchSpanProcessor,
  ParentBasedSampler,
  TraceIdRatioBasedSampler,
  TracerProvider,
  type ReadableSpan,
  type SpanExporter,
} from "@opentelemetry/sdk-trace";
import { readWebMonitorConfig } from "./webMonitor";

type Config = NonNullable<ReturnType<typeof readWebMonitorConfig>>;
type ExportCallback = Parameters<SpanExporter["export"]>[1];

const SEND_TIMEOUT_MS = 5000;
const MAX_ATTRIBUTES = 30;
const MIN_INTERNAL_MS = 5;
// Order matches the OpenTelemetry SpanKind enum.
const SPAN_KINDS = ["internal", "server", "client", "producer", "consumer"];
// ExportResultCode from @opentelemetry/core, which this file does not import.
const SUCCESS = 0;
const FAILED = 1;

const hrToMs = ([seconds, nanos]: HrTime) => seconds * 1000 + nanos / 1e6;

// Kept on globalThis so dev hot reloads don't register a second provider.
const globalStore = globalThis as typeof globalThis & { __webMonitorTracing?: boolean };

export function startTracing(): boolean {
  const config = readWebMonitorConfig();
  if (!config || globalStore.__webMonitorTracing) return false;
  if (process.env.NEXT_PHASE === "phase-production-build") return false;
  globalStore.__webMonitorTracing = true;

  const rate = Number(process.env.WEB_MONITOR_TRACE_SAMPLE_RATE ?? 1);
  const provider = new TracerProvider({
    sampler: new ParentBasedSampler({
      root: new TraceIdRatioBasedSampler(Number.isFinite(rate) ? Math.min(1, Math.max(0, rate)) : 1),
    }),
    spanProcessors: [
      new BatchSpanProcessor({
        exporter: new WebMonitorSpanExporter(config),
        scheduledDelayMillis: 2000,
        maxExportBatchSize: 200,
        maxQueueSize: 2000,
      }),
    ],
  });
  // The context manager carries the current span across awaits, so spans
  // started inside a request (or inside traceUpstream) become its children.
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  trace.setGlobalTracerProvider(provider);
  return true;
}

export class WebMonitorSpanExporter implements SpanExporter {
  private readonly monitorHost: string;

  constructor(private readonly config: Config) {
    this.monitorHost = new URL(config.endpoint).host;
  }

  export(spans: ReadableSpan[], done: ExportCallback) {
    const events = spans.filter((span) => isWorthSending(span) && !this.isMonitorTraffic(span)).map(toItem);
    if (!events.length) return done({ code: SUCCESS });
    const { appId, env, release, endpoint, key } = this.config;
    fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(key ? { "X-Web-Monitor-Key": key } : {}),
      },
      body: JSON.stringify({ app: appId, env, release, source: "server", events }),
      cache: "no-store",
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    }).then(
      () => done({ code: SUCCESS }),
      // Monitoring must never affect the site; the batch is dropped.
      () => done({ code: FAILED }),
    );
  }

  shutdown() {
    return Promise.resolve();
  }

  // Sending telemetry is itself a fetch, and every browser beacon is a
  // request to /api/web-monitor/ingest. Exporting those spans would fill the
  // monitor with its own traffic (and each export would trace the next one).
  private isMonitorTraffic(span: ReadableSpan) {
    const values = [span.name, ...Object.values(span.attributes)].filter((v) => typeof v === "string");
    return values.some((v) => v.includes(this.monitorHost) || v.includes("/api/web-monitor/"));
  }
}

// Next.js also records startup work (loading modules) as spans outside any
// request, and many sub-millisecond steps inside each request.
function isWorthSending(span: ReadableSpan) {
  if (span.kind !== SpanKind.INTERNAL) return true;
  if (!span.parentSpanContext) return false;
  return span.status.code === SpanStatusCode.ERROR || hrToMs(span.duration) >= MIN_INTERNAL_MS;
}

// Fetch span names contain the full URL; query strings can carry tokens.
const URL_QUERY = /(https?:\/\/[^\s?#)'"]+)[?#][^\s)'"]*?(?=(?::\d+){1,2}(?=[\s)'"]|$)|[\s)'"]|$)/g;
const withoutQueries = (text: string) => text.replace(URL_QUERY, "$1");

function toItem(span: ReadableSpan) {
  const { attributes } = span;
  const status = attributes["http.response.status_code"] ?? attributes["http.status_code"];
  const route = attributes["next.route"] ?? attributes["http.route"];
  return {
    kind: "span",
    ts: Math.round(hrToMs(span.startTime)),
    data: {
      traceId: span.spanContext().traceId,
      spanId: span.spanContext().spanId,
      parentSpanId: span.parentSpanContext?.spanId,
      name: withoutQueries(span.name),
      spanKind: SPAN_KINDS[span.kind] ?? "internal",
      durationMs: Math.round(hrToMs(span.duration) * 10) / 10,
      ok: span.status.code !== SpanStatusCode.ERROR,
      httpStatus: typeof status === "number" ? status : Number(status) || undefined,
      route: typeof route === "string" ? route : undefined,
      upstream: attributes["web_monitor.upstream"] === true,
      attrs: pickAttributes(attributes, span.status.message),
    },
  };
}

// Primitive values only, URL query strings removed (they can carry tokens or
// emails). The monitor scrubs again on arrival.
function pickAttributes(attributes: Attributes, statusMessage?: string) {
  const out: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (Object.keys(out).length >= MAX_ATTRIBUTES) break;
    if (key === "web_monitor.upstream") continue;
    if (typeof value === "string") {
      out[key] = /url|target/i.test(key) ? value.split(/[?#]/)[0] : withoutQueries(value).slice(0, 500);
    } else if (typeof value === "number" || typeof value === "boolean") {
      out[key] = value;
    }
  }
  if (statusMessage) out["error.message"] = statusMessage.slice(0, 500);
  return out;
}
```

`instrumentation.ts` (project root, next to `app/`):

```ts
import type { Instrumentation } from "next";

// Next.js internal control-flow errors (redirect, notFound, dynamic bailouts)
// are not failures.
const IGNORED_DIGEST = /^(NEXT_|DYNAMIC_SERVER_USAGE|BAILOUT_TO_CLIENT_SIDE_RENDERING)/;

export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const { startWebMonitor, recordServerError } = await import(
    "@/lib/observability/webMonitor"
  );
  if (!startWebMonitor()) return;

  // Request traces (OpenTelemetry). Loaded here so the SDK never reaches
  // the Edge runtime or the browser bundle.
  const { startTracing } = await import("@/lib/observability/tracing");
  startTracing();

  process.on("unhandledRejection", (reason) => {
    recordServerError(reason, "/", { kind: "unhandledRejection" });
  });
  process.on("uncaughtExceptionMonitor", (error) => {
    recordServerError(error, "/", { kind: "uncaughtException" });
  });
}

export const onRequestError: Instrumentation.onRequestError = async (
  error,
  request,
  context,
) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const digest = (error as { digest?: unknown } | null)?.digest;
  if (typeof digest === "string" && IGNORED_DIGEST.test(digest)) return;

  const { recordServerError } = await import("@/lib/observability/webMonitor");
  recordServerError(error, request.path.split("?")[0], {
    kind: "request",
    method: request.method,
    routePath: context.routePath,
    routeType: context.routeType,
    routerKind: context.routerKind,
    renderSource: "renderSource" in context ? context.renderSource : undefined,
  });
};
```

If the project already has an `instrumentation.ts`, add these lines to its `register()` and `onRequestError` instead of replacing it.

**Calls to other services.** Wrap each call your app makes to an API, CMS or commerce back end, so it appears as a named span in the trace and in **Slowest upstream calls** on the Overview:

```ts
import { traceUpstream } from "@/lib/observability/webMonitor";

export function getCart(id: string) {
  return traceUpstream("Commerce API: getCart", CART_API_URL, async (report) => {
    const res = await fetch(`${CART_API_URL}/carts/${id}`, { cache: "no-store" });
    // Failures the code handles itself (no exception) are reported explicitly;
    // thrown errors are recorded automatically.
    if (!res.ok) report({ ok: false, status: res.status, reason: "http" });
    return res.json();
  });
}
```

Use a readable, low-variety name (for example `"CMS: page"`, `"GraphQL: getCart"`), never a URL with ids. The dashboard groups calls by name.

**Logs.** Server `console.warn` and `console.error` output is sent automatically once `startWebMonitor()` runs, including what Next.js and libraries print; set `WEB_MONITOR_CAPTURE_CONSOLE=false` to turn that off. For your own log lines, use the helper; each line is linked to the request it was written in:

```ts
import { log } from "@/lib/observability/webMonitor";

log.info("Cart merged", { items: cart.items.length });
log.warn("Price fallback used", { sku });
log.error("Payment provider declined", { status: res.status });
```

Keep messages short and put values in the second argument. The monitor removes emails, card numbers, tokens and URL query strings before storing either. Browser `console.error` calls appear on the Logs page too; the browser script already sends them.

**Busy sites.** Every request becomes a trace of roughly 3–10 spans. If storage fills up, set `WEB_MONITOR_TRACE_SAMPLE_RATE` (for example `0.1` records one request in ten). Errors are always sent; only errors from recorded requests link to a trace.

### 2.6 Hosting notes

- **Vercel, Netlify, Node server:** environment variables are available at runtime; nothing extra.
- **Serverless platforms** (Vercel functions, Amplify compute, Lambda) may pause the process right after a response. Spans and errors are sent every 2 seconds, so the last batch can arrive late (on the next request) or be lost when the instance shuts down.
- **AWS Amplify:** console variables reach the build but not the running server. Write the server variables into `.env.production` in `amplify.yml`'s build phase, before `npm run build`:

  ```yaml
  - env | grep -e ^WEB_MONITOR_ >> .env.production
  ```

## 3. Other websites

Any site can load the script with one tag. Two options:

**Recommended: through your own server.** Add a server route at `/web-monitor/ingest` on your domain that forwards the request body to `<monitor URL>/ingest` with the header `X-Web-Monitor-Key: <ingest key>` (the logic of [§2.3](#23-forward-browser-data-with-the-key) in your server's language). Then:

```html
<script
  src="https://web-monitor-iota.vercel.app/monitor.js"
  data-endpoint="/web-monitor/ingest"
  data-app-id="shop-frontend"
  data-env="production"
  data-release="1.4.2"
  defer
></script>
```

If your CSP lists script sources, add the monitor URL to `script-src`, or proxy `/monitor.js` through your server too.

**Direct, for internal or test sites only:** point `data-endpoint` at `https://<monitor URL>/ingest` and add `data-key="<ingest key>"`. The key is then visible in page source, so anyone could send fake data. Your CSP needs the monitor URL in both `script-src` and `connect-src`.

| Attribute | Purpose |
| --- | --- |
| `data-endpoint` | Where batches are sent; may be relative |
| `data-app-id` | Your app ID |
| `data-env` | Environment |
| `data-release` | Optional release |
| `data-key` | Only for direct sending |

The script collects web vitals (LCP, CLS, INP, FCP, TTFB), long tasks, JavaScript errors, `console.error`, failed and slow `fetch`/XHR calls, and page views including client-side route changes. It sends batches every 5 seconds, every 10 events, and when the tab is hidden.

## 4. Node.js backends

Copy `lib/observability/webMonitor.ts` from [§2.5](#25-server-errors-logs-request-traces-and-upstream-calls), install `@opentelemetry/api` (it imports it), and set the same environment variables. Outside Next.js:

```ts
import { recordServerError, startWebMonitor } from "./webMonitor";

startWebMonitor();

// Express: register after your routes.
app.use((err, req, res, next) => {
  recordServerError(err, req.route?.path ?? req.path, { kind: "request", method: req.method });
  next(err);
});

process.on("unhandledRejection", (reason) => recordServerError(reason, "/", { kind: "unhandledRejection" }));
```

Use the route pattern (`/orders/:id`), not the real path, so errors on different ids group together.

Request traces need a framework that creates request spans, as Next.js does. Outside Next.js, report calls to other services with `recordUpstreamCall({ name, url, durationMs, ok, status })` from the same file; they appear under **Slowest upstream calls** but not on the Traces page.

The `NEXT_PUBLIC_` names work outside Next.js too; they are ordinary environment variables there.

## 5. Any backend (HTTP)

Send a JSON array to `POST <monitor URL>/api/ingest` with the header `X-Web-Monitor-Key`. Batch items and send every few seconds rather than one request per event, and never let a failed send affect your app.

```bash
curl -X POST "https://web-monitor-iota.vercel.app/api/ingest" \
  -H "Content-Type: application/json" \
  -H "X-Web-Monitor-Key: $INGEST_KEY" \
  -d '[{"type":"server-error","appId":"shop-api","env":"production","url":"/orders/:id","ts":1765370000000,
        "data":{"name":"TimeoutError","message":"Payment provider timed out","stack":"...","kind":"request"}}]'
```

| `type` | `data` fields |
| --- | --- |
| `server-error` | `name`, `message`, `stack`, `kind`, `method`, `routePath` |
| `server-span` | `name`, `host`, `durationMs`, `ok`, `status`, `reason`, `message` |

`ts` is milliseconds since 1970 (UTC). Responses: `202` stored, `401` wrong key, `400` not JSON, `413` body over 1 MB, `503` storage unavailable. The full format, including traces and logs, is in the [README](../README.md#post-apiingest).

## 6. Check that it works

1. **Monitor reachable:** `https://<monitor URL>/healthz` returns `ok`.
2. **Key correct:** the `curl` command in §5 with your key returns `202` (a wrong key returns `401`).
3. **Browser data:** open your site, accept analytics cookies, browse two or three pages, then switch tabs (this sends the batch). In the browser's developer tools → Network, a request to `/api/web-monitor/ingest` (or your endpoint) returns `204` or `202`.
4. **Dashboard:** open the monitor, choose **Last hour** and your environment. Page views and vitals appear within a few seconds of the batch being sent.
5. **Server data:** trigger a request that calls an upstream service; it appears under **Slowest upstream calls** within a few seconds.
6. **Traces:** open **Traces**; each server request is listed. Open one to see its timeline: the request, its render, and each wrapped call with the `fetch` beneath it.
7. **Performance and Requests:** after a few page views, **Performance** lists your routes with their vitals, and **Requests** lists each wrapped call with its failure rate and p95.
8. **Logs:** call `log.info("monitor check")` in a page or route, load it, and open **Logs**. The line appears within a few seconds; expand it and use **Open the request trace**.

## 7. Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| Nothing in the browser Network tab | The visitor has not allowed analytics, `NEXT_PUBLIC_WEB_MONITOR_APP_ID` is empty, or the script was added with a plain `<script>` tag in a client component |
| `monitor.js` returns 404 | `WEB_MONITOR_URL` is empty or ends with `/monitor.js`; it must be the bare monitor URL |
| Ingest requests succeed but the dashboard stays empty | The forwarding route sends no key or a wrong one (the monitor answers `401`, which the route hides on purpose). Check `WEB_MONITOR_KEY` on the server |
| Browser data arrives, server data does not | Server environment variables are missing at runtime (see Amplify in §2.6), or `instrumentation.ts` is not in the project root |
| CSP errors in the browser console | The script or endpoint is not on your own domain; use the forwarding setup or add the monitor URL to the CSP |
| Monitor returns `503` | The monitor's `INGEST_KEY`, `DASHBOARD_PASSWORD` or `MONGODB_URI` is not set, or MongoDB is unreachable |
| Traces page stays empty | The OpenTelemetry packages are not installed, `startTracing()` is not called in `register()`, or `WEB_MONITOR_TRACE_SAMPLE_RATE` is `0`. Tracing never runs during `next build` |
| Logs page stays empty | `startWebMonitor()` is not called in `register()`, or the log is written in the Edge runtime (only the Node.js runtime sends logs) |
| A log line has no **Open the request trace** link | Tracing is off, the request was not sampled, or the line was written outside a request (at startup or in a timer) |
| A trace shows the request but no upstream calls | The calls are not wrapped in `traceUpstream()`, or they run outside the request (for example in a background job) |
| Errors from different pages are not grouped | The `url` or `routePath` sent is the real path with ids; send the route pattern instead |
