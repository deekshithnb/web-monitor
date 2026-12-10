# PH1-01 – Product Requirements and Feature Catalogue

| Field | Value |
| --- | --- |
| Work item | PH1-01 |
| Status | Draft for review |
| Related | [Capacity](capacity-and-volume-baseline.md) · [Privacy & security](privacy-and-security-requirements.md) · [NFRs](non-functional-requirements.md) · [Inventory](existing-monitoring-inventory.md) · [Assumptions & open questions](assumptions-and-open-questions.md) · [Glossary](glossary.md) |

Identifiers used in this document:

- `F-<AREA>-nn`: features. Areas are RUM, ERR, API, TRC, CEV, DSH, ALR, TEN, SDK, DAT and INT.
- `M-nn`: metrics.
- `EV-nn`: event categories.
- `EXT-nn`: extensibility requirements.

Priorities use MoSCoW:

- **Must** is required for the first release (MVP).
- **Should** comes in the first release after MVP.
- **Could** is later.
- **Won't (now)** is explicitly out of scope.

Privacy references (`PRV-`, `SEC-`) and NFR references (`NFR-`) point to the sibling documents.

## 1. Product vision

A self-hostable, framework-agnostic frontend observability product. It lets engineering teams see how real users experience their web applications (speed, errors, API behaviour), connect those experiences to backend work, and get alerted when this degrades. It is privacy-aware by default, costs far less to run than commercial RUM suites, and is built on open standards: W3C Trace Context, OpenTelemetry and the Web Vitals definitions.

**Positioning:** a focused alternative to Grafana Faro, Sentry Performance, Datadog RUM and New Relic Browser for teams that want:

1. predictable infrastructure cost instead of per-session pricing;
2. data that stays in their own infrastructure;
3. a small, dependable SDK.

**Product scope:** this is a product and not one company's tool. Requirements are written for many organizations, projects, applications and environments. The prototype (`server.mjs`, `src/monitor.ts`) and the first pilot application (a Next.js 16 storefront, see the [inventory](existing-monitoring-inventory.md)) are evidence and test beds. They are not the product boundary.

## 2. Target users and use cases

| Persona | Goal | Representative use cases |
| --- | --- | --- |
| Frontend engineer | Find and fix slow pages and client errors | UC-01 See which routes fail LCP/INP p75 and why (attribution). UC-02 Open a grouped error with a readable stack trace, breadcrumbs and affected browsers. |
| Backend / platform engineer | Know when the frontend suffers because of a backend | UC-03 Follow a slow page from browser to API to upstream call (trace). UC-04 See failing or slow GraphQL operations by name. |
| Engineering manager / tech lead | Track quality over releases | UC-05 Compare release N with N-1 on vitals and error rate. UC-06 Weekly trend of health per application and environment. |
| SRE / on-call | Be told about regressions quickly, without noise | UC-07 Receive an alert when error rate or p75 latency crosses a threshold; acknowledge, mute and see history. |
| SEO / product owner | Keep Core Web Vitals in the "good" band | UC-08 Share of page views that are good, needs improvement or poor, by route and device. |
| Organization admin (customer) | Onboard teams safely | UC-09 Create projects and environments, issue ingest credentials, invite users with roles, configure masking and retention. |
| Platform operator (self-hosting) | Run the product reliably and cheaply | UC-10 Deploy with Docker; monitor ingest health; size storage; back up and restore. |
| SDK integrator | Add monitoring in minutes without hurting performance | UC-11 Install one package or script, set a public key, plug in their consent manager, optionally add a framework integration. |

## 3. Feature catalogue

### 3.1 Real User Monitoring (RUM)

| ID | Feature | Priority | Metrics | Privacy | NFR |
| --- | --- | --- | --- | --- | --- |
| F-RUM-01 | Collect Core Web Vitals (LCP, INP, CLS) with attribution | Must | M-01, M-02, M-03 | PRV-11 | NFR-SDK-02 |
| F-RUM-02 | Collect FCP and TTFB | Must | M-04, M-05 | — | NFR-SDK-02 |
| F-RUM-03 | Navigation timing breakdown and page-load duration | Must | M-06, M-07 | — | NFR-SDK-02 |
| F-RUM-04 | Resource loading summary (slowest, largest, failed by type) | Should | M-08 | PRV-02 | NFR-SDK-02, NFR-SDK-05 |
| F-RUM-05 | Long tasks and long animation frames | Must (long tasks), Should (LoAF) | M-09, M-10 | PRV-11 | NFR-SDK-02 |
| F-RUM-06 | Page views and route changes for multi-page apps and SPAs, with a route *template* | Must | M-11 | PRV-02 | — |
| F-RUM-07 | Route and page-level performance aggregation | Must | M-01…M-07 by route | — | NFR-DSH-01 |
| F-RUM-08 | Session and page-view identifiers (anonymous, random, rotating) | Must | — | PRV-05 | — |
| F-RUM-09 | Device, browser, OS, connection type and country context | Must | — | PRV-03, PRV-04 | — |
| F-RUM-10 | Soft-navigation vitals for SPAs (per-route LCP/INP after client-side navigation) | Could | M-01, M-02 | — | — |

### 3.2 JavaScript error monitoring

| ID | Feature | Priority | Privacy | NFR |
| --- | --- | --- | --- | --- |
| F-ERR-01 | Capture uncaught exceptions (`window.onerror` / `error` event) | Must | PRV-08 | NFR-SDK-07 |
| F-ERR-02 | Capture unhandled promise rejections | Must | PRV-08 | NFR-SDK-07 |
| F-ERR-03 | Capture resource and script load failures (`error` event in capture phase on elements) | Must | PRV-02 | — |
| F-ERR-04 | Optional `console.error` capture (off by default) | Could | PRV-08 | — |
| F-ERR-05 | Manual `captureError(error, context)` API | Must | PRV-09 | — |
| F-ERR-06 | Framework error integrations (React error boundary, Vue `errorHandler`, Angular `ErrorHandler`) as **separate packages** | Should | PRV-08 | NFR-MNT-06 |
| F-ERR-07 | Stack trace normalization across engines (V8, SpiderMonkey, JavaScriptCore) | Must | PRV-08 | — |
| F-ERR-08 | Source-map symbolication on the server (maps uploaded privately per release) | Should | SEC-12 | NFR-ING-08 |
| F-ERR-09 | Error grouping into issues (fingerprint), de-duplication, client-side rate limiting of repeats | Must | — | NFR-SDK-07 |
| F-ERR-10 | Issue frequency, first/last seen, affected sessions, browsers and routes | Must | PRV-05 | NFR-DSH-01 |
| F-ERR-11 | Release and environment correlation (regressions per release) | Must | — | — |
| F-ERR-12 | Breadcrumbs (navigation, network, clicks without text, custom); bounded, last N | Should | PRV-10 | NFR-SDK-04 |
| F-ERR-13 | Issue workflow (resolve, ignore, reopen on regression) | Should | — | — |

### 3.3 API monitoring

| ID | Feature | Priority | Privacy | NFR |
| --- | --- | --- | --- | --- |
| F-API-01 | `fetch` instrumentation (all input forms: string, URL, Request) | Must | PRV-02, PRV-06 | NFR-SDK-08 |
| F-API-02 | `XMLHttpRequest` instrumentation | Must | PRV-02, PRV-06 | NFR-SDK-08 |
| F-API-03 | Status code, duration, outcome (ok, http-error, network-error, abort, timeout) | Must | — | — |
| F-API-04 | Request and response size where the platform exposes it (Resource Timing `transferSize` / `encodedBodySize`, Content-Length) | Should | — | — |
| F-API-05 | Endpoint grouping: path templating (`/api/products/:id`), host and method | Must | PRV-02 | NFR-DSH-03 |
| F-API-06 | GraphQL operation monitoring: operation name and type; GraphQL errors inside HTTP 200 counted as failures | Must | PRV-07 | — |
| F-API-07 | Configurable URL include and exclude lists (regex or glob), always excluding the SDK's own endpoint | Must | PRV-13 | — |
| F-API-08 | Correlation ID capture (configured response header, e.g. `x-request-id`) | Should | PRV-06 | — |
| F-API-09 | Backend trace correlation through `traceparent` propagation to allowlisted origins (see F-TRC) | Should | SEC-10 | — |
| F-API-10 | Server-side upstream timings from a Node SDK (SSR/backend calls) | Must | PRV-02 | NFR-SRV-01 |

### 3.4 Distributed tracing (future; designed now)

| ID | Feature | Priority |
| --- | --- | --- |
| F-TRC-01 | W3C Trace Context (`traceparent`, `tracestate`) identifiers; no proprietary format | Should |
| F-TRC-02 | Propagate `traceparent` only to allowlisted origins (prevents CORS breakage and leaking to third parties) | Should |
| F-TRC-03 | Browser spans for document load, fetch/XHR and custom spans; parent–child relations | Should |
| F-TRC-04 | Accept backend spans over OTLP/HTTP from any OpenTelemetry SDK | Should |
| F-TRC-05 | Link a document request to its server-side render trace (`Server-Timing` header or `<meta>` carrying the trace id) | Could |
| F-TRC-06 | Head-based sampling decided in the SDK and honoured by the `sampled` flag; tail sampling is out of scope | Should |
| F-TRC-07 | Trace explorer: waterfall, critical path, search by route, duration and error | Should |

### 3.5 Custom metrics and events

| ID | Feature | Priority |
| --- | --- | --- |
| F-CEV-01 | `track(name, attributes)` custom events | Must |
| F-CEV-02 | `measure(name, value, unit, attributes)` custom numeric metrics (e.g. "search results rendered", ms) | Should |
| F-CEV-03 | Custom spans `startSpan(name)` for user-defined timings (integrates with F-TRC) | Should |
| F-CEV-04 | Per-project attribute schema: declared names and types, cardinality limits, unknown attributes dropped or flagged | Must |
| F-CEV-05 | Global context `setContext({ ... })` and anonymous user tags, governed by PRV rules | Should |

### 3.6 Dashboards

| ID | Feature | Priority | NFR |
| --- | --- | --- | --- |
| F-DSH-01 | Application overview: health score, key figures with period-over-period change | Must | NFR-DSH-01 |
| F-DSH-02 | Environment switcher and environment-level views | Must | — |
| F-DSH-03 | Web Vitals dashboard: p75 trends, good/NI/poor distribution, by route, device and connection; attribution drill-down | Must | NFR-DSH-01 |
| F-DSH-04 | Errors dashboard: issue list and issue detail | Must | NFR-DSH-01 |
| F-DSH-05 | API dashboard: per endpoint or operation p50/p75/p95, error rate, volume | Must | NFR-DSH-01 |
| F-DSH-06 | Server view: server errors and upstream calls | Must | — |
| F-DSH-07 | Trace explorer (F-TRC-07) | Should | NFR-DSH-02 |
| F-DSH-08 | Historical trends up to the aggregate retention (13 months by default) | Should | NFR-DSH-04 |
| F-DSH-09 | Global filters: application, environment, release, browser, device, OS, country, route, plus date presets and a custom range; kept in the URL | Must | — |
| F-DSH-10 | Release and environment comparison | Should | — |
| F-DSH-11 | Configurable widgets and saved dashboards | Could | — |
| F-DSH-12 | Data export (CSV/JSON) of the current view | Could | SEC-08 |

### 3.7 Alerting

| ID | Feature | Priority | NFR |
| --- | --- | --- | --- |
| F-ALR-01 | Threshold rules on error rate, Web Vitals p75, API latency and failure rate, custom metrics | Should | NFR-ALR-01 |
| F-ALR-02 | Degradation rules (compared with a baseline window) | Could | NFR-ALR-01 |
| F-ALR-03 | Availability rule: no data received or ingest failures for an application | Should | NFR-ALR-01 |
| F-ALR-04 | Severity, grouping of related firings, cooldown, muting windows | Should | NFR-ALR-02 |
| F-ALR-05 | Pluggable notification channels: email, Slack, generic signed webhook (first three); others via plugins | Should | NFR-ALR-01 |
| F-ALR-06 | Alert history and state (pending, firing, resolved, acknowledged) | Should | — |

### 3.8 Multi-tenancy and administration

| ID | Feature | Priority |
| --- | --- | --- |
| F-TEN-01 | Data model Organization → Project → Application → Environment, from the first schema | Must |
| F-TEN-02 | Every stored row carries `org_id` and `project_id`; every query is scoped by them | Must |
| F-TEN-03 | Per-project public ingest key (browser) and secret ingest key (server); rotation; revocation | Must |
| F-TEN-04 | Roles: Owner, Admin, Member, Viewer (organization and project scope) | Must (single org), Should (multi-org UI) |
| F-TEN-05 | Project settings: allowed origins, sampling, masking rules, retention, attribute schema | Must |
| F-TEN-06 | Organization settings: members, SSO (OIDC), default retention, data region label | Should |
| F-TEN-07 | Self-service sign-up and multiple organizations on one deployment (SaaS mode) | Could |
| F-TEN-08 | Quotas and usage metering per project (events/day) | Should |
| F-TEN-09 | Tenant deletion and export (see PRV-38, PRV-39) | Should |

### 3.9 SDK and integrations

| ID | Feature | Priority |
| --- | --- | --- |
| F-SDK-01 | Framework-agnostic core browser SDK (`@<product>/browser`), ESM, plus a script-tag build | Must |
| F-SDK-02 | Plugin interface for collectors (vitals, errors, network, navigation…); each can be disabled | Must |
| F-SDK-03 | Consent adapter interface: granted, denied, pending, changed (PRV-20…PRV-25) | Must |
| F-SDK-04 | `beforeSend(event)` hook and declarative masking rules | Must |
| F-SDK-05 | Transport adapter (default `sendBeacon` / `fetch keepalive`; replaceable) | Must |
| F-SDK-06 | Node server SDK for SSR and backends: errors and upstream spans | Must |
| F-SDK-07 | Integrations as separate packages: React, Next.js, Vue, Angular, Apollo, Redux | Should (React, Next.js, Apollo), Could (others) |
| F-SDK-08 | Same-origin proxy recipe (avoids CSP changes and ad blockers; keeps server secrets off the browser) | Must (documented) |

### 3.10 Data management

| ID | Feature | Priority |
| --- | --- | --- |
| F-DAT-01 | Versioned event schema with a common envelope | Must |
| F-DAT-02 | Server-side validation, enrichment and scrubbing before storage | Must |
| F-DAT-03 | Configurable retention per data class (raw, aggregates, traces, issues) | Must |
| F-DAT-04 | Pre-aggregation (rollups) for dashboard and alert queries | Should |
| F-DAT-05 | Deletion by session or anonymous user id, and by tenant | Should |
| F-DAT-06 | Backup and restore | Must (self-hosted docs), Should (automation) |

### 3.11 Platform integrations

| ID | Feature | Priority |
| --- | --- | --- |
| F-INT-01 | OTLP/HTTP span ingestion (F-TRC-04) | Should |
| F-INT-02 | OIDC identity providers (Google, Azure AD, Okta, Keycloak) | Should |
| F-INT-03 | Notification provider plugins (F-ALR-05) | Should |
| F-INT-04 | Storage adapter boundary for raw telemetry (see the [technology evaluation](../architecture/technology-evaluation.md)) | Must (interface), Could (second implementation) |

## 4. Metric definitions

Common required attributes for every browser metric:

- `app`, `env`, `release`;
- `session_id`, `page_view_id`;
- `route` (template) and `url_path` (scrubbed);
- `browser`, `os`, `device_type`, `connection_type` (when available);
- `country` (derived on the server);
- `sdk_version`, `ts`.

"Validation" means how we prove the SDK measures correctly. NFR-SDK-09 adds tolerance targets.

| ID | Metric | Description | Type / unit | Collection method | Browser support | Standard | Extra attributes | Privacy concern | Priority | Validation |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| M-01 | LCP | Render time of the largest image or text block in the viewport | float, ms | `web-vitals` `onLCP` (PerformanceObserver `largest-contentful-paint`) | Chromium; Firefox 122+; Safari 26+ (verify exact versions in Phase 2). No data where unsupported, never estimated | Largest Contentful Paint (W3C draft), Web Vitals | element selector, resource URL (scrubbed), load delay / render delay breakdown, rating | Element selector may include IDs or text-derived classes → PRV-11 | Must | Compare with Chrome DevTools Performance panel and Lighthouse on reference pages; ±10% |
| M-02 | INP | Worst (≈p98) interaction latency over the page lifetime | float, ms | `web-vitals` `onINP` (Event Timing API) | Chromium only today; others report nothing | Event Timing (W3C), Web Vitals | interaction target selector, type, input delay / processing / presentation split, rating | Target selector → PRV-11 | Must | Scripted interactions with a known blocking handler (e.g. 300 ms busy loop) in Playwright |
| M-03 | CLS | Largest session window of unexpected layout shifts | float, unitless | `web-vitals` `onCLS` (Layout Instability API) | Chromium only | Layout Instability (WICG), Web Vitals | largest shift target selector, shift time | Selector → PRV-11 | Must | Fixture page that injects a known shift; compare with DevTools |
| M-04 | FCP | First text or image painted | float, ms | `web-vitals` `onFCP` (Paint Timing) | All evergreen browsers | Paint Timing (W3C) | rating | None | Must | DevTools / Lighthouse ±10% |
| M-05 | TTFB | Navigation start to first response byte | float, ms | `web-vitals` `onTTFB` (Navigation Timing L2) | All evergreen browsers | Navigation Timing L2 | waiting / DNS / connection / request phases | None | Must | Server-side timing header vs measured; ±10% |
| M-06 | Navigation timing breakdown | DNS, TCP, TLS, request, response, DOM processing, load phases | object of floats, ms | `performance.getEntriesByType('navigation')` | All evergreen browsers | Navigation Timing L2 | navigation type (navigate, reload, back-forward, prerender) | None | Must | Fixture server with injected delays per phase |
| M-07 | Page-load duration | `loadEventEnd` relative to navigation start | float, ms | Navigation Timing | All | Navigation Timing L2 | — | None | Must | As M-06 |
| M-08 | Resource loading summary | Per page: count, total transfer size, slowest N and failed resources by initiator type | aggregated object; ms, bytes | `PerformanceObserver('resource')`, buffered; summarized in the SDK, not one event per resource | All; `transferSize` is 0 for cross-origin without `Timing-Allow-Origin` | Resource Timing L2 | initiator type, host, path (scrubbed) | Third-party URLs can carry identifiers → PRV-02 | Should | Fixture page with known slow and large assets |
| M-09 | Long tasks | Main-thread tasks over 50 ms: count, total blocking time (sum of time over 50 ms), longest | aggregated; count, ms | `PerformanceObserver('longtask')` | Chromium only | Long Tasks API | attribution container (limited) | None | Must | Fixture with a known busy loop |
| M-10 | Long animation frames (LoAF) | Frames over 50 ms with script attribution | aggregated; ms | `PerformanceObserver('long-animation-frame')` | Chromium 123+ | LoAF (WICG) | script source URL (scrubbed), function name | Script URLs → PRV-02 | Should | Fixture with attributed script |
| M-11 | Page view | A document load or a client-side route change | event; count | load plus History API (`pushState`, `replaceState`, `popstate`), or a framework router integration | All | — | route template, referrer (origin only by default), navigation type | Full URLs and referrers carry personal data → PRV-02 | Must | Compare with server access logs or analytics within ±5% (after consent and sampling adjustment) |
| M-12 | Error count / rate | Errors per page view and per session | derived; ratio | From error events / page views | — | — | — | — | Must | Fixture throws known errors |
| M-13 | API latency | Duration of fetch/XHR | float, ms | Wrapper timing (`performance.now()` start and end) | All | — | method, host, path template, status, outcome, GraphQL operation | URL → PRV-02 | Must | Mock server with known delays ±5 ms |
| M-14 | API failure rate | Failed calls / total by group | derived; ratio | From API events | — | — | — | — | Must | Mock server returning known error ratios |
| M-15 | Server upstream latency | Duration of server-side upstream calls | float, ms | Node SDK wrapper | Node 20+ | — | operation, host, outcome | Host only, no path by default | Must | Unit tests with fake timers |

## 5. Event categories

All events share one envelope (F-DAT-01). The full field list and its classification are in the [privacy document §1](privacy-and-security-requirements.md#1-data-classification).

```jsonc
{
  "schema": "1.0",                 // event schema version (NFR-MNT-03)
  "event_id": "uuid-v7",           // idempotency / dedup key (NFR-ING-06)
  "type": "vital",                 // EV category
  "ts": 1733800000000,             // client timestamp, ms; server corrects skew
  "project_key": "pk_…",           // public key; resolves org/project/app on the server
  "env": "production",
  "release": "2026.12.1+a1b2c3d",
  "session_id": "random-128bit",   // rotates; not a user identifier
  "page_view_id": "random",
  "trace_id": "optional-32hex",
  "context": { "route": "/product/[slug]", "url_path": "/product/abc", "sdk": "1.0.0" },
  "data": { /* type-specific payload */ }
}
```

| ID | Category | `type` | Payload summary | Schema requirement | Producer |
| --- | --- | --- | --- | --- | --- |
| EV-01 | Web Vital | `vital` | name, value, rating, delta, navigation type, attribution | Fixed schema | Browser |
| EV-02 | Navigation / page view | `pageview` | route, referrer origin, navigation type, timing breakdown (M-06/07) | Fixed | Browser |
| EV-03 | Resource summary | `resources` | M-08 aggregate | Fixed | Browser |
| EV-04 | Main-thread | `longtask` / `loaf` | M-09/M-10 aggregate per page view | Fixed | Browser |
| EV-05 | Error | `error` | kind (exception, rejection, resource, console, manual), name, message, stack, fingerprint hint, breadcrumbs | Fixed; message and stack scrubbed | Browser, Node |
| EV-06 | Network | `network` | method, host, path template, status, outcome, duration, sizes, GraphQL operation, correlation id | Fixed | Browser |
| EV-07 | Custom event | `custom` | name, attributes | Name plus project-declared attributes (F-CEV-04) | Browser, Node |
| EV-08 | Custom metric | `metric` | name, value, unit, attributes | As EV-07 | Browser, Node |
| EV-09 | Span | `span` (or OTLP) | trace id, span id, parent, name, kind, start, duration, status, attributes | OTLP-compatible | Browser, Node, any OTel SDK |
| EV-10 | Server error | `server-error` | as EV-05, plus route, method, render source | Fixed | Node |
| EV-11 | Server upstream span | `server-span` | operation, host, duration, outcome | Fixed (moves into EV-09 once tracing lands) | Node |
| EV-12 | SDK self-report | `sdk` | dropped-event counts, queue overflows, init failures | Fixed | Browser, Node |

## 6. Integration requirements

| ID | Requirement |
| --- | --- |
| INTG-01 | Installation by npm package (ESM, tree-shakable) **or** by a single `<script>` tag; same behaviour. |
| INTG-02 | Initialization takes a public project key, environment, release and endpoint; no secret is ever required in the browser (SEC-03). |
| INTG-03 | The endpoint may be relative (same-origin proxy) or absolute. Telemetry is sent as `text/plain` or using another CORS-safelisted request so that no preflight is needed (NFR-SDK-06). |
| INTG-04 | The SDK works under strict CSP: no `eval`, no inline scripts it creates itself, and it supports a nonce passed by the host. The required CSP additions are documented (one `script-src` entry or none when self-hosted or proxied, one `connect-src` entry). |
| INTG-05 | Initialization is idempotent: a second `init` is ignored with a warning (the pilot app previously mounted Faro twice, see the [inventory](existing-monitoring-inventory.md)). |
| INTG-06 | Framework integrations add routing, error boundaries and client instrumentation, and depend on the core. The core never imports a framework. |
| INTG-07 | Server SDK: Node 20+; never blocks or throws into a request; works in serverless and long-running processes; disabled during builds. |
| INTG-08 | Any OpenTelemetry SDK can send spans over OTLP/HTTP (F-INT-01). |

## 7. Multi-tenant requirements

| ID | Requirement | First release | Later |
| --- | --- | --- | --- |
| TEN-01 | Hierarchy Organization → Project → Application → Environment | Model and IDs present; one org per deployment is acceptable | Many orgs per deployment (SaaS) |
| TEN-02 | Tenant scoping of all data and queries (`org_id`, `project_id`) | Must | — |
| TEN-03 | Credentials per project (public key, secret key), rotation | Must | Per-environment keys |
| TEN-04 | RBAC (Owner, Admin, Member, Viewer) | Must, single org | Custom roles |
| TEN-05 | Per-project configuration (origins, sampling, masking, retention, schema) | Must | Per-environment overrides |
| TEN-06 | Quotas and usage metering | Should | Billing integration |
| TEN-07 | Data-region label per org; physical isolation option (separate database per tenant) | Label only | Dedicated storage per tenant |

**Isolation model for the first release:** shared database with row-level tenant columns. Tenant scoping is enforced in the query layer by a single mandatory filter builder, and the database user has no cross-tenant query path. The justification is in [ADR-0003](../architecture/decisions/README.md). Physical isolation is a later option (TEN-07).

## 8. Extensibility requirements

| ID | Requirement |
| --- | --- |
| EXT-01 | Collectors are plugins with `setup(ctx)` / `teardown()`; the core ships vitals, errors, network and navigation; each can be turned off to save bytes. |
| EXT-02 | New event types are added by schema version bump plus registration in the ingestion validator; unknown types are rejected with a counted reason, never stored blindly. |
| EXT-03 | Storage is behind an interface (`TelemetryWriter`, `TelemetryReader`) so the analytics store can be replaced (F-INT-04). |
| EXT-04 | Notification channels are plugins with `send(alert)`; adding one requires no change to the alert engine. |
| EXT-05 | Identity providers via OIDC configuration, not code. |
| EXT-06 | Masking rules, URL exclusions and attribute schemas are data (project configuration), not code. |
| EXT-07 | Public HTTP APIs are versioned (`/v1/…`) and described in OpenAPI. |

## 9. Product assumptions

The full list is in [assumptions-and-open-questions.md](assumptions-and-open-questions.md). The ones that shape this document:

- **AS-01:** The first customer is the pilot storefront. The product must still be usable by any browser application.
- **AS-02:** Self-hosted, single-organization deployment comes first; SaaS multi-org later.
- **AS-03:** Browser support: the last 2 major versions of Chrome, Edge, Firefox and Safari (desktop and mobile). Metrics a browser does not support are reported as missing, not estimated.
- **AS-04:** Consent is the integrator's responsibility; the SDK enforces whatever state the consent adapter reports.

## 10. Out of scope (product, not just Phase 1)

| ID | Item | Reason |
| --- | --- | --- |
| OOS-01 | Session replay / DOM recording | High privacy risk and storage cost; revisit after the core is proven |
| OOS-02 | Native mobile SDKs | Different runtime; browser first |
| OOS-03 | Synthetic / uptime checks | Different product; F-ALR-03 covers "no data" |
| OOS-04 | Log management | Not frontend RUM; OTLP logs could come later |
| OOS-05 | Tail-based trace sampling | Needs a stateful collector; head sampling first |
| OOS-06 | Capturing request or response bodies | Privacy by design (PRV-06) |
| OOS-07 | Product analytics (funnels, cohorts) | Custom events allow basic counts only |

## 11. Open questions and decisions required

The details are in [assumptions-and-open-questions.md](assumptions-and-open-questions.md). These block Phase 2 design:

- **OQ-01:** Product name and package scope (`@<product>/…`).
- **OQ-02:** Licence model (open source, open core, proprietary).
- **OQ-03:** Is SaaS multi-org in the 12-month roadmap? It changes how much is built in F-TEN-07.
- **OQ-05:** Pilot application traffic figures (measured), to replace the hypothetical scenarios.
- **OQ-08:** Who acts as data controller and data processor for self-hosted versus SaaS? This needs legal review.
