/**
 * Web Monitor kit for Next.js: request tracing, Node.js runtime only.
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

import {
  context,
  isSpanContextValid,
  propagation,
  SpanKind,
  SpanStatusCode,
  trace,
  TraceFlags,
  type Attributes,
  type Context,
  type HrTime,
  type TextMapGetter,
  type TextMapPropagator,
  type TextMapSetter,
} from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import {
  BatchSpanProcessor,
  ParentBasedSampler,
  SamplingDecision,
  TraceIdRatioBasedSampler,
  TracerProvider,
  type ReadableSpan,
  type Sampler,
  type SamplingResult,
  type Span,
  type SpanExporter,
  type SpanProcessor,
} from "@opentelemetry/sdk-trace";
import { featureOn } from "./metrics";
import {
  flushesPerRequest,
  flushNow,
  noteTracingStarted,
  readWebMonitorConfig,
  requestWaitUntil,
  sendToMonitor,
  type WebMonitorConfig as Config,
} from "./server";
type ExportCallback = Parameters<SpanExporter["export"]>[1];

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
  const share = Number.isFinite(rate) ? Math.min(1, Math.max(0, rate)) : 1;
  const ratio = new TraceIdRatioBasedSampler(share);
  const health = (globalThis as { __webMonitorHealth?: { sender: { sampleRate: number } } }).__webMonitorHealth;
  if (health) health.sender.sampleRate = share;
  const batches = new BatchSpanProcessor({
    exporter: new WebMonitorSpanExporter(config),
    scheduledDelayMillis: 2000,
    maxExportBatchSize: 200,
    maxQueueSize: 2000,
  });
  const provider = new TracerProvider({
    // Requests the browser started arrive "sampled"; the rate here still decides.
    sampler: new RecordEveryRequest(new ParentBasedSampler({ root: ratio, remoteParentSampled: ratio })),
    spanProcessors: [new RequestRegistry(), flushesPerRequest() ? new FlushOnRequestEnd(batches) : batches],
  });
  // The context manager carries the current span across awaits, so spans
  // started inside a request (or inside traceUpstream) become its children.
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  trace.setGlobalTracerProvider(provider);
  // Continues the trace in an incoming traceparent header, which the browser
  // script adds to the site's own fetch and XHR calls.
  propagation.setGlobalPropagator(new TraceparentPropagator());
  noteTracingStarted();
  return true;
}

/**
 * Keeps a request span that sampling left out as "recorded, not sampled", so
 * per-route response figures (responses.ts) count every request while only
 * sampled traces are exported. Its child spans stay unrecorded, so this costs
 * one span object per request.
 */
export class RecordEveryRequest implements Sampler {
  constructor(private readonly inner: Sampler) {}

  shouldSample(...args: Parameters<Sampler["shouldSample"]>): SamplingResult {
    const result = this.inner.shouldSample(...args);
    const kind = args[3];
    if (result.decision === SamplingDecision.NOT_RECORD && kind === SpanKind.SERVER && featureOn("routes")) {
      return { decision: SamplingDecision.RECORD };
    }
    return result;
  }

  toString() {
    return `RecordEveryRequest{${this.inner.toString()}}`;
  }
}

const MAX_TRACKED = 2000;
const registryStore = globalThis as typeof globalThis & {
  __webMonitorServerSpans?: Map<string, Span>;
  __webMonitorEndedTraces?: Set<string>;
  __webMonitorRequestEnded?: (traceId: string, attributes: Record<string, unknown>) => void;
};

/**
 * Request spans by trace id while their requests run, so responses.ts can
 * read the route pattern Next.js matched; and the trace ids whose request
 * span has ended. Both bounded, oldest dropped first.
 */
export class RequestRegistry implements SpanProcessor {
  private readonly spans = (registryStore.__webMonitorServerSpans ??= new Map());
  private readonly ended = (registryStore.__webMonitorEndedTraces ??= new Set());

  onStart(span: Span) {
    if (span.kind !== SpanKind.SERVER) return;
    if (this.spans.size >= MAX_TRACKED) this.spans.delete(this.spans.keys().next().value!);
    this.spans.set(span.spanContext().traceId, span);
  }

  onEnd(span: ReadableSpan) {
    if (span.kind !== SpanKind.SERVER) return;
    const traceId = span.spanContext().traceId;
    if (this.ended.size >= MAX_TRACKED) this.ended.delete(this.ended.values().next().value!);
    this.ended.add(traceId);
    // A response that finished first is recorded now, under the route Next.js just set.
    try {
      registryStore.__webMonitorRequestEnded?.(traceId, span.attributes);
    } catch {}
    // Kept a moment for a response that finishes after its span.
    setTimeout(() => {
      this.spans.delete(traceId);
      this.ended.delete(traceId);
    }, 10_000).unref?.();
  }

  forceFlush() {
    return Promise.resolve();
  }

  shutdown() {
    return Promise.resolve();
  }
}

/**
 * For serverless hosts: when a request's server span ends, sends the queued
 * spans, errors and logs at once instead of on the next 2-second timer, which
 * may never fire once the host freezes the function. Where the host offers
 * `waitUntil` (taken while the request is still running), the function is
 * kept alive until the send finishes.
 */
export class FlushOnRequestEnd implements SpanProcessor {
  private readonly keepAlive = new WeakMap<object, (promise: Promise<unknown>) => void>();

  constructor(private readonly inner: SpanProcessor) {}

  onStart(span: Span, parentContext: Context) {
    this.inner.onStart(span, parentContext);
    if (span.kind !== SpanKind.SERVER) return;
    const waitUntil = requestWaitUntil();
    if (waitUntil) this.keepAlive.set(span, waitUntil);
  }

  onEnd(span: ReadableSpan) {
    this.inner.onEnd(span);
    if (span.kind !== SpanKind.SERVER) return;
    const send = Promise.all([this.inner.forceFlush(), flushNow()]).then(
      () => undefined,
      () => undefined,
    );
    this.keepAlive.get(span)?.(send);
  }

  forceFlush() {
    return this.inner.forceFlush();
  }

  shutdown() {
    return this.inner.shutdown();
  }
}

const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

/** W3C trace context (traceparent only), without depending on @opentelemetry/core. */
export class TraceparentPropagator implements TextMapPropagator {
  inject(ctx: Context, carrier: unknown, setter: TextMapSetter) {
    const span = trace.getSpanContext(ctx);
    if (!span || !isSpanContextValid(span)) return;
    const flags = (span.traceFlags & TraceFlags.SAMPLED).toString(16).padStart(2, "0");
    setter.set(carrier, "traceparent", `00-${span.traceId}-${span.spanId}-${flags}`);
  }

  extract(ctx: Context, carrier: unknown, getter: TextMapGetter) {
    const raw = getter.get(carrier, "traceparent");
    const match = TRACEPARENT.exec((Array.isArray(raw) ? raw[0] : raw)?.trim() ?? "");
    if (!match) return ctx;
    const spanContext = { traceId: match[1], spanId: match[2], traceFlags: parseInt(match[3], 16) & 1, isRemote: true };
    return isSpanContextValid(spanContext) ? trace.setSpanContext(ctx, spanContext) : ctx;
  }

  fields() {
    return ["traceparent"];
  }
}

export class WebMonitorSpanExporter implements SpanExporter {
  private readonly monitorHost: string;

  constructor(private readonly config: Config) {
    this.monitorHost = new URL(config.endpoint).host;
  }

  export(spans: ReadableSpan[], done: ExportCallback) {
    const events = spans.filter((span) => isWorthSending(span) && !this.isMonitorTraffic(span)).map(toItem);
    if (!events.length) return done({ code: SUCCESS });
    const { appId, env, release } = this.config;
    // Retries, gzip and the batch id are handled by the shared sender; it never throws.
    void sendToMonitor(this.config, { app: appId, env, release, source: "server", events }, events.length).then((ok) =>
      done({ code: ok ? SUCCESS : FAILED }),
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
