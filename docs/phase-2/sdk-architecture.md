# PH2-02 – Frontend SDK and Integration Architecture

| Field | Value |
| --- | --- |
| Work item | PH2-02 |
| Status | Proposed |
| Contract artifact | [contracts/typescript/sdk-public-api.d.ts](contracts/typescript/sdk-public-api.d.ts) |
| Phase 1 inputs | F-SDK-*, F-RUM-*, F-ERR-*, F-API-*, F-CEV-*, INTG-01…08, EXT-01, PRV-01…27, MASK-*, CAP-20…28, NFR-SDK-*, NFR-CMP-* |
| Evidence | Prototype `src/monitor.ts` (7.2 KB gzip): reused logic, new structure (INV-R1) |

## 1. Package architecture

The packages are evaluated against the brief's proposal. A package exists only if it has an independent consumer or an independent dependency set.

| Package | Keep? | Responsibility | Runtime dependencies | Consumers |
| --- | --- | --- | --- | --- |
| `@obs/contracts` (brief: `sdk-types`) | **Yes, renamed** | TypeScript types for config, events and the public API; **JSON Schemas** of the wire format; schema version constants | None | All SDKs, the platform (validation), tests |
| `@obs/core` (brief: `sdk-core`) | **Yes** | Runtime-agnostic pipeline: client, plugin registry, event builder, consent gate, sampler, masking engine, processors, rate limiter, queue, batcher, retry policy, `Transport` interface | `@obs/contracts` (types only, erased at build) | `@obs/browser`, `@obs/node` |
| `@obs/browser` (brief: `sdk-browser`) | **Yes** | Browser collectors, browser transport (`sendBeacon`/`fetch`), lifecycle (`pagehide`/`visibilitychange`), session store (`sessionStorage`), trace header injection, script-tag build | `@obs/core`, `web-vitals` | Customers, framework packages |
| `@obs/node` | **Yes (added)** | Server errors, outbound HTTP timing, background sender with `sk_` key, serverless flush | `@obs/core` | Customers, `@obs/nextjs/server` |
| `@obs/react` | **Yes** | `ErrorBoundary`, `useObservability`, router adapters (React Router) | `@obs/browser` (peer), `react` (peer) | React apps, `@obs/nextjs` |
| `@obs/nextjs` | **Yes** | Client entry: `<ObservabilityProvider>` (mount once, App Router route templates). Server entry `@obs/nextjs/server`: `register()` and `onRequestError` for `instrumentation.ts`, proxy route handler helper | `@obs/react` (peer), `@obs/browser` (peer), `@obs/node` (server entry only), `next` (peer) | Next.js apps |
| `@obs/vue` | Later (Could, NFR-CMP-05) | `app.config.errorHandler`, Vue Router adapter | `@obs/browser`, `vue` (peers) | Vue apps |
| `@obs/angular` | Later (Could) | `ErrorHandler` provider, Router events adapter | `@obs/browser`, `@angular/core` (peers) | Angular apps |
| `@obs/sdk-vanilla` | **No** | — | — | Vanilla JS uses `@obs/browser` directly (ESM or the script-tag build). A separate package would add nothing |
| `@obs/otel-bridge` | Later (Could) | Exports SDK spans through an OpenTelemetry tracer | `@opentelemetry/api` | OTel users |

```mermaid
flowchart BT
  contracts["@obs/contracts (types + JSON Schema)"]
  core["@obs/core"] --> contracts
  browser["@obs/browser"] --> core
  node["@obs/node"] --> core
  react["@obs/react"] --> browser
  next["@obs/nextjs"] --> react
  nextserver["@obs/nextjs/server"] --> node
  vue["@obs/vue"] --> browser
  angular["@obs/angular"] --> browser
  platform["platform (ingest validation)"] --> contracts
```

**Rules** (NFR-MNT-06, checked in CI):

- `@obs/core` imports no DOM types at runtime and no framework.
- Framework packages use **peer** dependencies on the SDK, so an app never gets two SDK copies.
- `@obs/nextjs/server` must never be importable from a client component. It begins with `import "server-only"`.

**Build outputs:**

- ESM (`.mjs`) plus types for every package.
- `@obs/browser` also ships an IIFE script-tag build: `obs.min.js`, global `Obs`.
- Target ES2017 for browser packages (NFR-MNT-01, NFR-CMP-01) and ES2022 for Node.
- `sideEffects: false`, so unused collectors are tree-shaken away.

**Size budget** (NFR-SDK-01), enforced by `size-limit` in CI:

| Bundle | Budget (gzip) | Estimate basis |
| --- | --- | --- |
| `@obs/core` | 4 KB | Prototype transport and queue logic ≈ 1.5 KB, plus the new consent, masking, plugin and processor code |
| `@obs/browser` (core + default collectors) | 12 KB | Prototype ≈ 7.2 KB with similar collectors; `web-vitals/attribution` included |
| `@obs/browser` (all collectors, tracing) | 15 KB | — |
| `@obs/react` / `@obs/nextjs` client | 3 KB each | — |

## 2. Initialization

### 2.1 API

```ts
import { init } from "@obs/browser";

const obs = init({
  key: "pk_live_8f3K…",                  // public key (required)
  endpoint: "/api/obs/ingest",           // default: https://ingest.<platform>/v1/ingest/events
  app: "storefront",                     // application slug (required)
  environment: "production",             // required
  release: "2026.12.1+a1b2c3d",          // recommended
  collectors: { webVitals: true, errors: true, http: true, navigation: true,
                resources: true, longTasks: true, tracing: false },
  sampling: { sessions: 1, httpSuccess: 0.25 },     // errors are always 1 (CAP-22)
  privacy: { queryParamAllowlist: ["utm_source"], excludeUrls: [/\/checkout\/payment/],
             maskRules: [], captureConsoleErrors: false },
  consent: myConsentAdapter,             // optional (PRV-20…25)
  attributes: { tenant_tier: "gold" },   // global custom attributes (PRV-12 rules)
  tracePropagationTargets: ["same-origin", "https://api.example.com"],
  remoteConfig: true,                    // fetch /v1/sdk-config/{key}
  debug: false,
});
```

The brief's illustrative `initObservability` naming is replaced by `init` plus a returned `ObservabilityClient`, matching common SDK conventions. Its fields map directly onto the brief's example:

| Brief field | This API |
| --- | --- |
| `projectKey` | `key` |
| `features` | `collectors` |
| `sampling.performance` | `sampling.sessions` |
| `sampling.errors` | Always 1; not configurable down, so failures are never sampled away (CAP-22) |

### 2.2 Initialization behaviour

| Step | Behaviour | Requirement |
| --- | --- | --- |
| 1 | **Idempotent.** If a client already exists on `globalThis.__OBS__` with the same key, return it and log a debug warning. A *different* key returns `NoopClient` and logs an error (two projects on one page are not supported in v1) | INTG-05 |
| 2 | **Validate config** synchronously (small hand-written validator, not Ajv in the browser, to save bytes). On an invalid required field, return `NoopClient` and `console.warn` once. **Never throw** | NFR-REL-01 |
| 3 | Reject `sk_` keys (SEC-03) | SEC-03 |
| 4 | Read the consent state. If `pending` or `denied`, register the collectors lazily but do not start sending | PRV-20/21 |
| 5 | Session sampling decision: sampled out → `NoopClient` for the session (decision cached in `sessionStorage`) | CAP-20 |
| 6 | Defer collector setup to `requestIdleCallback` (2 s timeout), or after `load` if earlier. `web-vitals` uses buffered entries, so nothing is lost | NFR-SDK-03 |
| 7 | Remote config: fetch `GET /v1/sdk-config/{key}` with an in-memory cache. When it arrives it may **narrow** settings (lower sampling, more masking, disable collectors, kill switch PRV-24) but never widen what local code disabled | EXT-06, PRV-24 |

### 2.3 Defaults

| Setting | Default |
| --- | --- |
| collectors | `webVitals`, `navigation`, `errors`, `resourceErrors`, `http`, `longTasks` on; `resources` on (summary only); `tracing` off; `consoleErrors` off |
| sampling | `sessions: 1`, `httpSuccess: 1`, errors 1 |
| batching | 50 events / 64 KB / 5 s / lifecycle flush (CAP-21) |
| queue | 100 events / 128 KB (CAP-24) |
| retries | 2, exponential backoff 1 s → 4 s with ±30% jitter (CAP-25) |
| privacy | Query strings dropped (MASK-05), referrer origin only, MASK-01…06 on, no user id, no console capture |
| trace propagation | Same-origin only (SEC-10) |
| session | Random 128-bit id in `sessionStorage`, rotated after 30 min idle and after 24 h (PRV-05) |

### 2.4 Consent

`ConsentAdapter { get(): "granted" | "denied" | "pending"; subscribe(fn): unsubscribe }`, as specified in Phase 1 PRV-20…25.

`obs.setConsent(state)` is the manual alternative for integrators who have no adapter object. Transitions:

```mermaid
stateDiagram-v2
  [*] --> pending: adapter present
  [*] --> granted: no adapter (PRV-25)
  pending --> granted: collectors start, buffered vitals reported
  pending --> denied: buffers cleared
  granted --> denied: stop collectors, clear queue + session id (PRV-21)
  denied --> granted: new session id (PRV-23)
  granted --> disabled: kill switch (PRV-24)
  pending --> disabled
  denied --> disabled
```

### 2.5 Shutdown

`await obs.shutdown({ flush: true, timeoutMs: 2000 })`:

1. Tears down all collectors and restores patched `fetch`, XHR and `history` **only if no other code re-patched them after us**. Otherwise it keeps a pass-through wrapper.
2. Flushes the queue.
3. Clears `globalThis.__OBS__`.

## 3. Collector architecture

Every collector is a plugin ([§4](#4-plugin-and-extension-system)) with the same shape. Collectors never talk to each other. They only call `ctx.emit()` and may read `ctx.getContext()`.

| Collector | Event type(s) | Source API | Lifecycle notes | Phase 1 |
| --- | --- | --- | --- | --- |
| `webVitals` | `web_vital` | `web-vitals/attribution`: `onLCP`, `onINP`, `onCLS`, `onFCP`, `onTTFB` (`reportAllChanges: false`) | Final values are reported on `visibilitychange: hidden`; the transport flushes in the same tick | M-01…05 |
| `navigation` | `page_view` (with the navigation timing breakdown on the first page view) | Navigation Timing L2; History API patch **or** a manual `obs.navigation.reportPageView()` from a router integration | Integration mode `routing: "manual"` disables the history patch to avoid double counting | M-06, M-07, M-11 |
| `resources` | `resource_summary` (one per page view) | `PerformanceObserver({type:"resource", buffered:true})` | Aggregated in memory (bounded: top 10 slowest, top 10 largest, failed count by initiator type); emitted at page-view end | M-08 |
| `longTasks` | `long_task_summary` (one per page view) | `PerformanceObserver("longtask")`, plus `long-animation-frame` where supported | Count, total blocking time, longest, top 5 LoAF scripts | M-09, M-10 |
| `errors` | `error` (`kind`: `exception` / `rejection` / `console` / `manual`) | `window` `error` (bubble) and `unhandledrejection`; `console.error` wrapper only if enabled | Fingerprint hint computed client-side (for rate limiting only; the server recomputes) | F-ERR-01/02/04/05/07/09 |
| `resourceErrors` | `resource_error` | `window` `error` in the **capture** phase where `event.target` is an element (`img`, `script`, `link`, `video`) | URL reduced per PRV-02 | F-ERR-03 |
| `http` | `http_request` | Patched `fetch` (string, URL, `Request`) and `XMLHttpRequest` (`open`/`send`/`loadend`) | Excludes the SDK endpoint and `excludeUrls`; GraphQL operation from the JSON body's `operationName` **only when the body is a string ≤ 64 KB** (never stored) or from the `x-apollo-operation-name` header; optional `traceparent` injection | F-API-01…09, M-13/14 |
| `custom` | `custom_event`, `custom_metric` | Public API `track`, `measure` | Attribute schema enforced server-side; the client enforces size limits | F-CEV-01/02 |
| `tracing` (optional) | `span` | Document-load span + `http_request` spans + `startSpan` | Off by default; W3C ids | F-TRC-01…06 |
| `sdkHealth` (internal) | `sdk_health` | Internal counters | At most once per page view, only when something was dropped | EV-12 |

Collector interface (also in the `.d.ts` contract):

```ts
interface Collector extends Integration {
  /** Event types this collector may emit, for documentation and tests. */
  readonly emits: readonly EventType[];
}
```

## 4. Plugin and extension system

One small concept, `Integration`, covers collectors, framework adapters and custom processors:

```ts
interface Integration {
  name: string;                      // unique; duplicate names → second one ignored
  version?: string;                  // semver of the plugin
  requires?: string;                 // semver range of @obs/core it supports, e.g. "^1.0.0"
  setup(ctx: IntegrationContext): void | Teardown;
}

interface IntegrationContext {
  readonly config: Readonly<ResolvedConfig>;
  emit(draft: EventDraft): void;                       // into the pipeline
  getContext(): Readonly<PageContext>;                 // route, page_view_id, session_id
  on<K extends keyof SdkHooks>(hook: K, fn: SdkHooks[K]): Unsubscribe;
  addProcessor(p: EventProcessor): Unsubscribe;        // custom event processors
  logger: Logger;                                      // no-op unless debug
}

interface SdkHooks {
  pageView(ctx: PageContext): void;                    // route change
  consentChange(state: ConsentState): void;
  beforeFlush(batch: readonly TelemetryEvent[]): void;
  shutdown(): void;
}

type EventProcessor = (event: TelemetryEvent) => TelemetryEvent | null; // null = drop
```

| Concern | Rule |
| --- | --- |
| Registration | `init({ integrations: [myPlugin()] })` or `obs.addIntegration(p)`; default collectors are built-in integrations enabled by `collectors` flags |
| Lifecycle | `setup` runs once, after consent is granted (collectors) or immediately (non-collecting plugins with `phase: "early"`); its returned `Teardown` runs on `shutdown` or `denied` |
| Isolation | `setup`, hooks and processors run inside try/catch; a failure disables **that** plugin only and increments `sdk_health.plugin_errors` (NFR-REL-01) |
| Order | Processors run in registration order, after built-in masking and before `beforeSend` |
| Compatibility | If `requires` does not match the core version, the plugin is skipped with a debug warning |
| Versioning | Plugins follow semver; the hook set is part of the core's public API (changes = core major) |

There is deliberately no dependency injection, no plugin-to-plugin messaging and no async plugin loading.

## 5. Framework integration contracts

| Integration | Contract with `@obs/browser` | Responsibilities |
| --- | --- | --- |
| Vanilla | `init()` directly or `<script src="obs.min.js" data-key data-app data-env data-release>` (auto-init from `document.currentScript`, falling back to `script[data-obs-key]`, as in the prototype fix) | — |
| React (`@obs/react`) | `<ObservabilityProvider options>` calls `init` once (module-level guard, so Strict Mode double-invoke is safe); `<ErrorBoundary fallback>` calls `obs.captureError(error, { componentStack })`; `useObservability()` returns the client | Error boundary; React Router v6/v7 adapter that sets `routing: "manual"` and reports `matchRoutes()` patterns as route templates |
| Next.js (`@obs/nextjs`) | Client: `<ObservabilityProvider>` placed in the root layout (or a shared layout component); `"use client"`; reports page views from `usePathname()` changes with the template from `useParams()` (each param value is replaced by `[name]` and catch-all arrays by `[...name]`); `routing: "manual"` | App Router route templates; mount once per document; works with `cacheComponents` (no data reads during render); `next/script` nonce passthrough for the script-tag variant |
| Next.js server (`@obs/nextjs/server`) | `export const { register, onRequestError } = createInstrumentation({ key: process.env.OBS_SECRET_KEY, … })` for `instrumentation.ts`; `createIngestProxy()` returns a route handler `POST` that forwards to the platform with the `sk_` key | Node runtime only (`NEXT_RUNTIME === "nodejs"`); off during `next build` (`NEXT_PHASE`); ignores Next.js control-flow digests; `performance.now()` for durations (INV-F04); no `Date.now()` in prerender |
| Vue (`@obs/vue`, later) | `app.use(obsPlugin, options)`; `app.config.errorHandler` chaining; Vue Router `afterEach` → `reportPageView(route.matched.at(-1).path)` | — |
| Angular (`@obs/angular`, later) | `provideObservability(options)`; `ErrorHandler` that delegates to the previous handler; `Router.events` (`NavigationEnd`) → route config path | — |

**Next.js specifics:**

| Concern | Design |
| --- | --- |
| Client vs server boundaries | The provider is a client component that renders `null` (and its children), so server components above it stay server components |
| Hydration | `init` runs in `useEffect`, never during render, so there are no hydration mismatches. Vitals are still complete because buffered performance entries cover the time before init |
| Navigation | App Router client transitions are detected from `usePathname()`. The core history patch is off to avoid double counting |
| Route identification | A template from `useParams()` as described above; route groups are invisible in URLs and are not needed |
| Server-side exclusion | `@obs/nextjs` (client) has no Node imports; `@obs/nextjs/server` starts with `import "server-only"`; the client bundle never includes `@obs/node` |
| Script initialization alternative | `<Script src="/api/obs/sdk.js" strategy="afterInteractive" nonce={nonce} data-…>` with the proxy rewrite (prototype approach, INV-R6) for apps that do not want an npm dependency |
| CSP | npm variant: no CSP change. Proxy: `'self'` only. Direct: one `script-src` and one `connect-src` entry (INTG-04) |
| Consent | The app passes an adapter built from its own consent hook, e.g. the pilot's `useAllowsAnalytics` + `ev:cookie-consent-changed` (INV-R8). The core never knows about it |

## 6. Performance controls

| Control | Design | Requirement |
| --- | --- | --- |
| Asynchronous collection | Observers are passive; patched `fetch`/XHR add only `performance.now()` calls and a `finally`; no synchronous serialization in hot paths | NFR-SDK-02, NFR-SDK-08 |
| Lazy init | Collector setup after idle (§2.2 step 6); remote config fetched after setup | NFR-SDK-03 |
| Batching | Flush at 50 events, 64 KB serialized, 5 s, or on `visibilitychange:hidden` / `pagehide` / `shutdown` | CAP-21 |
| Sampling | Session-level (`sessions`), plus `httpSuccess` per event; `sample_rate` recorded on events so aggregates can be weighted | CAP-20/22 |
| Memory and queue limits | Queue ≤ 100 events / 128 KB; resource and long-task aggregators bounded; breadcrumbs ≤ 20; on overflow drop the oldest **non-error** events first and count them | CAP-24, NFR-SDK-04 |
| Error-loop guard | Same fingerprint ≤ 10/min; total ≤ 300 events per page view | NFR-SDK-07 |
| Transport | `sendBeacon(endpoint, Blob(text/plain))` when hidden or unloading; otherwise `fetch(endpoint, { method: "POST", keepalive: true, body, headers: {"content-type": "text/plain"} })` without `credentials` | NFR-SDK-06 |
| Compression | Only when the endpoint is **same-origin** (no preflight risk) and the batch is > 4 KB: `CompressionStream("gzip")` + `Content-Encoding: gzip` with `fetch`. Never for beacons or cross-origin. This **resolves a Phase 1 conflict** between CAP-27 and NFR-SDK-06 (see P1R-03 in [assumptions-and-open-decisions.md](assumptions-and-open-decisions.md)) | CAP-27, NFR-SDK-06 |
| Retry | Network error, 5xx, 429: up to 2 retries with exponential backoff and jitter; 429/503 `Retry-After` pauses sending for that duration (session-wide on repeated 429s); other 4xx: drop and count; `sendBeacon` failures (returns `false`) fall back once to `fetch keepalive` | CAP-25, CAP-28 |
| Offline | `navigator.onLine === false` → keep the queue (within limits) and retry on the `online` event; no IndexedDB in v1 | CAP-24 |
| Lifecycle | Listen to `visibilitychange` and `pagehide` (not `unload`, which breaks bfcache); restore state on `pageshow` with `persisted` (bfcache) by starting a new page view | NFR-SDK-03 |
| Never crash the host | Every entry point is wrapped; internal errors switch the SDK into no-op mode after 3 internal failures | NFR-REL-01 |

## 7. Error handling (inside the SDK)

| Situation | Behaviour |
| --- | --- |
| Invalid config | `NoopClient` + one `console.warn` (even without `debug`) |
| Collector `setup` throws | That collector disabled; counted |
| Processor throws | Event dropped (fail closed, MASK-09); counted |
| `beforeSend` throws | Batch dropped; counted |
| Transport keeps failing (> 10 consecutive failures) | Stop sending for the page; counted in memory; `sdk_health` sent on the next successful page |
| Browser lacks an API | Collector reports "unsupported" in `sdk_health` once and stays off |

## 8. Public API specification

The full TypeScript contract is in [contracts/typescript/sdk-public-api.d.ts](contracts/typescript/sdk-public-api.d.ts). Summary:

| Method | Behaviour |
| --- | --- |
| `init(options): ObservabilityClient` | §2 |
| `client.shutdown(opts?): Promise<void>` | §2.5 |
| `client.setConsent(state)` | Manual consent update (PRV-23) |
| `client.track(name, attributes?)` | `custom_event`; name `^[a-z][a-z0-9_.]{0,63}$`; ≤ 30 attributes |
| `client.measure(name, value, unit?, attributes?)` | `custom_metric`; `unit` ∈ `ms`, `s`, `bytes`, `count`, `percent`, `none` |
| `client.captureError(error, context?)` | `error` with `kind: "manual"`; non-`Error` values are wrapped |
| `client.setAttributes(attrs)` / `removeAttribute(key)` | Global attributes (PRV-12 rules apply) |
| `client.setUser(id \| null)` | Only if the project enables hashed user ids (PRV-05b, OQ-11); hashed with HMAC-SHA-256 in the browser using the project salt from remote config; otherwise a no-op with a debug warning |
| `client.navigation.reportPageView(route?)` | For manual routing integrations |
| `client.startSpan(name, opts?) → Span` | Only when tracing is enabled; otherwise a no-op span |
| `client.getTraceContext() → { traceId, spanId, traceparent } \| null` | For manual propagation |
| `client.updateConfig(partial)` | Only narrowing changes (sampling down, masking rules added, collectors off) |
| `client.addIntegration(i)` | §4 |
| `client.flush(): Promise<void>` | Force send |

## 9. Versioning strategy

| Item | Rule |
| --- | --- |
| Package versions | Semver. All `@obs/*` packages are released together with the same major (lockstep major, independent minors allowed). Changesets for changelogs |
| Wire format | `schema` major.minor in each batch (see [data §3](data-architecture-and-event-schemas.md#3-schema-versioning)); the SDK major does not imply a schema major |
| `sdk` block | `{ name: "@obs/browser", version }` in every batch, so the backend can handle quirks per version |
| Deprecation | Deprecated options warn in `debug` for one minor and are removed in the next major |
| Support window | The newest major is fully supported; the previous major gets security and compatibility fixes for 12 months (NFR-MNT-02/04) |

## 10. Testing requirements

| Layer | Tooling | What | Gate |
| --- | --- | --- | --- |
| Unit (core) | Vitest, Node environment | Builder, sampler (seeded, NFR-SDK-10), consent state machine, masking corpus (MASK acceptance), queue limits, retry policy | ≥ 85% coverage (NFR-MNT-05) |
| Unit (browser) | Vitest + happy-dom | Collector logic with fake `PerformanceObserver` entries | Same |
| Contract | Ajv against `@obs/contracts` JSON Schemas | Every emitted event type validates | 100% |
| Browser integration | Playwright: Chromium, Firefox, WebKit | Fixture pages from NFR-SDK-09 (vitals accuracy), fetch/XHR transparency suite (NFR-SDK-08), no preflights (NFR-SDK-06), bfcache and lifecycle, consent transitions | All pass in all engines |
| Performance | Playwright + Chrome DevTools Protocol trace on TE-1 (4× CPU slowdown); `size-limit` | Script time attributed to SDK URLs (init and per 10 events), long tasks, heap after 30 min (NFR-SDK-02/04) | Budgets met; regression > 10% fails |
| Framework examples | Example apps per integration (vanilla, React, Next.js) in CI | Mount once, route templates, error boundaries, server instrumentation | Pass |
| Compatibility matrix | Pre-release run on a real-device cloud for iOS Safari and Samsung Internet | NFR-CMP-01 | No errors |
