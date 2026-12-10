/**
 * @obs/browser public API — ARCHITECTURE CONTRACT (Phase 2), not an implementation.
 * Source of truth for Phase 3. See docs/phase-2/sdk-architecture.md.
 * `@obs` is a placeholder scope until the product name is decided (OQ-01).
 */

// ---------------------------------------------------------------- config

export type ConsentState = "granted" | "denied" | "pending";

export interface ConsentAdapter {
  get(): ConsentState;
  subscribe(listener: (state: ConsentState) => void): () => void;
}

export interface CollectorFlags {
  webVitals?: boolean;      // default true
  navigation?: boolean;     // default true
  resources?: boolean;      // default true (summary only)
  longTasks?: boolean;      // default true
  errors?: boolean;         // default true
  resourceErrors?: boolean; // default true
  consoleErrors?: boolean;  // default false (F-ERR-04)
  http?: boolean;           // default true
  tracing?: boolean;        // default false
}

export interface SamplingOptions {
  /** Probability a session is recorded at all (CAP-20). 0..1, default 1. */
  sessions?: number;
  /** Probability a *successful* http_request event is kept (CAP-22). Failures always kept. */
  httpSuccess?: number;
}

export interface MaskRule {
  /** Regex source; validated (no nested quantifiers), max 50 rules (MASK-08). */
  pattern: string;
  flags?: string;
  replacement: string;
  /** Field groups the rule applies to. */
  fields: Array<"url" | "message" | "stack" | "attributes" | "selector">;
}

export interface PrivacyOptions {
  queryParamAllowlist?: string[];          // MASK-05
  excludeUrls?: Array<string | RegExp>;    // PRV-13: no events at all
  maskRules?: MaskRule[];                  // MASK-08
  captureReferrer?: "origin" | "none";     // default "origin" (PRV-02)
}

export type Transport = (batch: string, opts: { unloading: boolean }) => Promise<TransportResult>;
export interface TransportResult { status: number | "network_error"; retryAfterMs?: number }

export interface InitOptions {
  /** Public project key, `pk_live_…` / `pk_test_…`. `sk_` keys are refused (SEC-03). */
  key: string;
  /** Default: the platform ingest URL. May be relative (same-origin proxy). */
  endpoint?: string;
  /** Application slug within the project: ^[a-z0-9][a-z0-9-]{0,62}$ */
  app: string;
  /** Environment slug: ^[a-z0-9][a-z0-9-]{0,62}$ */
  environment: string;
  release?: string;                        // ≤ 128 chars
  collectors?: CollectorFlags;
  sampling?: SamplingOptions;
  privacy?: PrivacyOptions;
  consent?: ConsentAdapter;
  /** Global attributes; ≤ 30 keys, values string|number|boolean, strings ≤ 256 chars. */
  attributes?: Record<string, string | number | boolean>;
  /** "same-origin" and/or absolute origins (SEC-10). Default ["same-origin"]. */
  tracePropagationTargets?: string[];
  /** "auto" patches history; "manual" expects reportPageView() from a router integration. */
  routing?: "auto" | "manual";
  remoteConfig?: boolean;                  // default true
  integrations?: Integration[];
  beforeSend?: (event: TelemetryEvent) => TelemetryEvent | null; // MASK-09, fail closed
  transport?: Transport;
  debug?: boolean;
}

// ---------------------------------------------------------------- plugins

export type Teardown = () => void;
export type Unsubscribe = () => void;
export type EventProcessor = (event: TelemetryEvent) => TelemetryEvent | null;

export interface PageContext {
  readonly sessionId: string;
  readonly pageViewId: string;
  readonly route: string | null;    // template, e.g. "/product/[slug]"
  readonly urlPath: string;         // scrubbed path
}

export interface SdkHooks {
  pageView(ctx: PageContext): void;
  consentChange(state: ConsentState): void;
  beforeFlush(batch: readonly TelemetryEvent[]): void;
  shutdown(): void;
}

export interface IntegrationContext {
  readonly config: Readonly<InitOptions>;
  emit(draft: EventDraft): void;
  getContext(): PageContext;
  on<K extends keyof SdkHooks>(hook: K, fn: SdkHooks[K]): Unsubscribe;
  addProcessor(processor: EventProcessor): Unsubscribe;
  logger: { debug(...a: unknown[]): void; warn(...a: unknown[]): void };
}

export interface Integration {
  name: string;
  version?: string;
  /** semver range of @obs/core this integration supports. */
  requires?: string;
  setup(ctx: IntegrationContext): void | Teardown;
}

// ---------------------------------------------------------------- events (wire types mirror the JSON Schema)

export type EventType =
  | "web_vital" | "page_view" | "resource_summary" | "long_task_summary"
  | "error" | "resource_error" | "http_request"
  | "custom_event" | "custom_metric" | "span" | "sdk_health";

export interface EventDraft {
  type: EventType;
  data: Record<string, unknown>;
  attrs?: Record<string, string | number | boolean>;
  traceId?: string;
  spanId?: string;
}

/** One event inside a batch; see telemetry-batch.v1.schema.json for exact rules. */
export interface TelemetryEvent {
  id: string;             // UUIDv7
  type: EventType;
  ts: number;             // client epoch ms
  session_id?: string;
  page_view_id?: string;
  route?: string;
  url_path?: string;
  trace_id?: string;
  span_id?: string;
  sample_rate?: number;   // 0 < r ≤ 1
  attrs?: Record<string, string | number | boolean>;
  data: Record<string, unknown>;
}

// ---------------------------------------------------------------- client

export type MetricUnit = "ms" | "s" | "bytes" | "count" | "percent" | "none";

export interface Span {
  readonly traceId: string;
  readonly spanId: string;
  setAttribute(key: string, value: string | number | boolean): void;
  setStatus(status: "ok" | "error", message?: string): void;
  end(endTime?: number): void;
}

export interface ObservabilityClient {
  readonly version: string;
  readonly enabled: boolean;   // false for NoopClient (invalid config, sampled out, disabled)
  setConsent(state: ConsentState): void;
  track(name: string, attributes?: Record<string, string | number | boolean>): void;
  measure(name: string, value: number, unit?: MetricUnit,
          attributes?: Record<string, string | number | boolean>): void;
  captureError(error: unknown, context?: Record<string, string | number | boolean>): void;
  setAttributes(attributes: Record<string, string | number | boolean>): void;
  removeAttribute(key: string): void;
  /** Hashed in-browser; no-op unless enabled for the project (PRV-05b). */
  setUser(id: string | null): void;
  navigation: { reportPageView(route?: string): void };
  startSpan(name: string, options?: { attributes?: Record<string, string | number | boolean>; startTime?: number }): Span;
  getTraceContext(): { traceId: string; spanId: string; traceparent: string } | null;
  /** Narrowing changes only (lower sampling, more masking, collectors off). */
  updateConfig(partial: Partial<Pick<InitOptions, "sampling" | "privacy" | "collectors">>): void;
  addIntegration(integration: Integration): void;
  flush(): Promise<void>;
  shutdown(options?: { flush?: boolean; timeoutMs?: number }): Promise<void>;
}

export declare function init(options: InitOptions): ObservabilityClient;
export declare function getClient(): ObservabilityClient | null;
