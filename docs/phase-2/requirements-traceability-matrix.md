# Requirements Traceability Matrix (Phase 2)

Chain: **Phase 1 requirement → component → technical design → API/event contract → security/privacy → validation → implementation phase.**

Component IDs (C1…C11) are from [system-architecture.md §2](system-architecture.md#2-system-components-and-responsibilities).

Abbreviations:

| Abbreviation | Document |
| --- | --- |
| SA | [system architecture](system-architecture.md) |
| SDK | [SDK architecture](sdk-architecture.md) |
| DA | [data architecture](data-architecture-and-event-schemas.md) |
| IP | [ingestion and processing](ingestion-and-processing-architecture.md) |
| API | [API and multi-tenant](api-and-multi-tenant-architecture.md) |
| DV | [deployment and validation](deployment-and-validation-strategy.md) |
| Schema | `contracts/schemas/telemetry-batch.v1.schema.json` |
| Ingest OAS / Platform OAS | `contracts/openapi/*.yaml` |
| d.ts | `contracts/typescript/sdk-public-api.d.ts` |

Implementation phases are proposed and need confirmation in Phase 3 planning:

| Phase | Scope |
| --- | --- |
| **P3** | Core: monorepo, contracts, SDK core/browser/node, ingest + processing + storage, validation spikes |
| **P4** | Platform API, auth, tenancy, query module, dashboard |
| **P5** | Tracing, alerting, framework integrations beyond React/Next.js, source maps |
| **P6** | Hardening, HA profile, SaaS features |

## 1. Features

| Phase 1 requirement | Component | Technical design | Contract | Security / privacy | Validation | Phase |
| --- | --- | --- | --- | --- | --- | --- |
| F-RUM-01/02 Web Vitals | C1 `webVitals` | SDK §3; DA §6.2 `web_vitals`, §6.3 `vitals_1m` | Schema `webVital`; Platform OAS `vitalsTimeseries` | PRV-11 selector rules; PRV-02 URL | NFR-SDK-09 fixtures (DV §6); SPK-01 accuracy | P3 / P4 |
| F-RUM-03 Navigation timing | C1 `navigation` | SDK §3; DA `page_views` | Schema `pageView.timing` | PRV-01 | Fixture server with delays | P3 |
| F-RUM-04 Resource summary | C1 `resources` | SDK §3 (bounded aggregator); DA `resource_summaries` | Schema `resourceSummary` | PRV-02 | Fixture page | P3 |
| F-RUM-05 Long tasks / LoAF | C1 `longTasks` | SDK §3; DA `long_task_summaries` | Schema `longTaskSummary` | PRV-02 | Busy-loop fixture | P3 |
| F-RUM-06 Page views / SPA | C1 `navigation`, C2 router adapters | SDK §3, §5 (Next.js `useParams` templates) | Schema `pageView` | PRV-01/02 | Playwright SPA fixture; SPK-04 | P3 |
| F-RUM-07 Route aggregation | C5 cardinality guard, C8 | DA §6.3; IP §7.1 | Platform OAS query endpoints | SEC-13 | NFR-DSH-01 benchmark | P4 |
| F-RUM-08 Session ids | C1 core | SDK §2.3 (`sessionStorage`, rotation) | Schema `session_id` pattern | PRV-05; P1R-07 | Unit tests | P3 |
| F-RUM-09 Context (UA, country) | C5 `enrich` | IP §4 step 6; DA §1.3 | Server-added fields | PRV-03/04 (IP and UA discarded) | Processor tests | P3 |
| F-RUM-10 Soft-navigation vitals | C1 | Deferred (Could) | — | — | — | Later |
| F-ERR-01/02/05/07 Exceptions, rejections, manual | C1 `errors` | SDK §3, §8 `captureError` | Schema `error` | PRV-08 limits; MASK | Error fixtures | P3 |
| F-ERR-03 Resource errors | C1 `resourceErrors` | SDK §3 (capture phase) | Schema `resourceError` | PRV-02 | Broken-asset fixture | P3 |
| F-ERR-04 Console errors | C1 `errors` (opt-in) | SDK §2.3 default off | Schema `mechanism: console` | PRV-08 | Unit | P3 |
| F-ERR-06 Framework errors | C2 | SDK §5 (ErrorBoundary, Vue/Angular handlers) | d.ts `captureError` | — | Example apps | P3 (React/Next) / P5 |
| F-ERR-08 Symbolication | C5 `symbolicate`, C11 blobs | IP §4 step 10; API releases | Ingest OAS `uploadSourceMaps` | SEC-12 private blobs | Fixture maps; p95 < 200 ms | P5 |
| F-ERR-09/10/11 Grouping, frequency, release | C5 `fingerprint`, C9 `issue-rollup` | DA §6.4 | Platform OAS `listIssues` | — | Grouping fixtures | P3 / P4 |
| F-ERR-12 Breadcrumbs | C1 | SDK §6 (≤ 20) | Schema `breadcrumbs` | PRV-10 | Unit | P3 |
| F-ERR-13 Issue workflow | C7 | API §1 Issues; DA `issues` | Platform OAS `updateIssue` | SEC-09 audit | API tests | P4 |
| F-API-01/02/03 fetch/XHR | C1 `http` | SDK §3 | Schema `httpRequest` | PRV-02/06 | NFR-SDK-08 transparency suite | P3 |
| F-API-04 Sizes | C1 `http` | SDK §3 | `request_bytes`, `response_bytes` | — | Fixture | P3 |
| F-API-05 Endpoint grouping | C1 + C5 `normalize` | IP §4 step 4 | `path_template` | MASK-06 | Templating tests | P3 |
| F-API-06 GraphQL | C1 `http`, C3 | SDK §3 (operation name only) | `graphql_operation`, `outcome: graphql_error` | PRV-07 (no variables or query text) | GraphQL mock | P3 |
| F-API-07 Exclusions | C1 | SDK §2.1 `excludeUrls` | d.ts `PrivacyOptions` | PRV-13 | Unit | P3 |
| F-API-08 Correlation id | C1 `http` | SDK §3 | `correlation_id` pattern | PRV-06 | Unit | P3 |
| F-API-09 Trace correlation | C1 `tracing` | SDK §2.3 propagation targets | `trace_id` | SEC-10 | No-CORS-error test | P5 |
| F-API-10 Server upstream | C3 | SDK §1 `@obs/node`; DA `http_requests` (`initiator = server`) | Schema (server batch example) | SEC-03/04 | Fake-timer tests; fault injection | P3 |
| F-TRC-01…06 Tracing | C1 `tracing`, C4 OTLP, C5 | ADR-0004; IP §1.1 `/v1/traces`; DA `spans` | Ingest OAS `ingestOtlpTraces`; Schema `span` | SEC-10 | End-to-end trace test; SPK-05 | P5 |
| F-TRC-07 Trace explorer | C8, C10 | IP §7.1 | Platform OAS `getTrace` | SEC-13 | NFR-DSH-02 | P5 |
| F-CEV-01/02 Custom events/metrics | C1 `custom` | SDK §8 `track`/`measure` | Schema `customEvent`/`customMetric`; d.ts | PRV-12 | Schema tests | P3 |
| F-CEV-03 Custom spans | C1 `tracing` | SDK §8 `startSpan` | d.ts `Span` | — | Unit | P5 |
| F-CEV-04 Attribute schema | C5 `validate`, C7 settings | DA §1.2 attrs; API settings `attributeSchema` | Schema `attrs`; Platform OAS `ProjectSettings` | PRV-12 | Cardinality tests | P3 / P4 |
| F-CEV-05 Context, user tags | C1 | SDK §8 `setAttributes`, `setUser` | d.ts | PRV-05b; OD-09 | Unit | P3 (attributes) / open (user) |
| F-DSH-01…06, 09 Dashboards and filters | C10, C8 | SA §6.6; IP §7 | Platform OAS query endpoints | SEC-13/20 | NFR-DSH-01, XSS corpus | P4 |
| F-DSH-07 Trace view | C10 | — | `getTrace` | — | NFR-DSH-02 | P5 |
| F-DSH-08 Historical trends | C8 | IP §7.1 (`*_1h`) | query endpoints | PRV-31 | 90-day benchmark | P4 |
| F-DSH-10/11/12 Comparison, widgets, export | C7/C8/C9 | API §1 (exports) | Platform catalogue | SEC-08 | Tests | P4 / later |
| F-ALR-01…06 Alerting | C9 (evaluation), C7 (rules) | DA `alert_rules`/`alert_events`; API §1 alerts | Platform OAS `createAlertRule`, `alertHistory` | SEC-09/14 | NFR-ALR-01…03 (alerting phase) | P5 |
| F-TEN-01/02 Hierarchy, scoping | C6, C7, C8 | DA §5, §10; API §6 | Platform OAS path nesting | SEC-11/13; ADR-0003 | Cross-tenant suite | P3 / P4 |
| F-TEN-03 Keys | C4, C7 | API §4; IP §1.4 | Platform OAS keys; Ingest OAS security | SEC-01…04 | Key lifecycle tests | P3 / P4 |
| F-TEN-04 RBAC | C7 | API §5 | Platform OAS (role in `/me`) | SEC-07/09 | Permission table tests | P4 |
| F-TEN-05/06 Settings, org settings | C7 | API §1, §2.1 example | `ProjectSettings` | SEC-22 | Validation tests | P4 |
| F-TEN-07 SaaS multi-org | C7 | API §1 (`POST /orgs`), DV M4 | Platform OAS `createOrg` | — | — | P6 (OD-03) |
| F-TEN-08 Quotas | C4, C9 | IP §1.2; DA `usage_daily` | Ingest OAS `getIngestLimits` | CAP-30 | Quota tests | P3 |
| F-TEN-09 Tenant deletion/export | C9 | DA §9 | API exports, `DELETE /orgs/{org}` | PRV-38/39 | Deletion report test | P4 |
| F-SDK-01/02 Core + plugins | C1 | SDK §1, §4 | d.ts `Integration` | — | size-limit, plugin isolation tests | P3 |
| F-SDK-03 Consent | C1 | SDK §2.4 | d.ts `ConsentAdapter` | PRV-20…25 | State-machine tests | P3 |
| F-SDK-04 Masking / beforeSend | C1 + C5 | SDK §6; IP §4 step 5 | d.ts `MaskRule`; Ingest OAS `SdkConfig.privacy` | MASK-01…09 | Masking corpus | P3 |
| F-SDK-05 Transport | C1 | SDK §6 | d.ts `Transport` | — | No-preflight test | P3 |
| F-SDK-06 Node SDK | C3 | SDK §1, §5 (Next.js server) | Schema (server example) | SEC-03/04 | Fault injection | P3 |
| F-SDK-07 Integrations | C2 | SDK §5 | — | — | Example apps; SPK-04 | P3 / P5 |
| F-SDK-08 Same-origin proxy | C2 `@obs/nextjs/server` | SDK §5; IP §1.4 | Ingest OAS bearer | SEC-03 | Pilot validation | P3 |
| F-DAT-01 Versioned schema | `@obs/contracts`, C5 `upgrade` | DA §3 | Schema `schema` field | — | Upgrader tests | P3 |
| F-DAT-02 Validation/scrubbing | C4/C5 | IP §4 | Schema | PRV-17 | Corpus | P3 |
| F-DAT-03 Retention | C6, C9 | DA §9 (per-row TTL) | `ProjectSettings.retention` | PRV-30…36 | TTL tests | P3 |
| F-DAT-04 Aggregates | ClickHouse materialized views | DA §6.3 | — | — | SPK-01 | P3 |
| F-DAT-05 Deletion | C9 | DA §9 | API `deletion-requests` | PRV-37 | Deletion tests | P4 |
| F-DAT-06 Backup | Operations | DA §9; DV §2 | — | PRV-36, SEC-18 | Restore drill | P3 (docs) / P6 |
| F-INT-01 OTLP | C4 | IP §1.1 | Ingest OAS | SEC-04 | OTLP compatibility | P5 |
| F-INT-02 OIDC | C7 | API §3; ADR-0008 | Auth endpoints | SEC-05 | OIDC test IdP (Keycloak in CI) | P4 |
| F-INT-03 Notifications | C9 plugins | SA §9 | — (alerting phase) | SEC-14 | Plugin contract | P5 |
| F-INT-04 Storage adapters | C6 | DA §8 | Interfaces | — | Adapter contract tests | P3 |

## 2. Non-functional requirements

| NFR | Design consideration | Validation | Phase |
| --- | --- | --- | --- |
| NFR-SDK-01 size | Package split, tree-shaking, budgets per entry (SDK §1) | size-limit in CI; SPK-02 | P3 |
| NFR-SDK-02/03 main thread, lazy init | Idle init, passive observers (SDK §2.2, §6) | DV §6 overhead method | P3 |
| NFR-SDK-04 memory | Bounded queues and aggregators (SDK §6) | 30-min heap test | P3 |
| NFR-SDK-05/06 network, no preflight | Batching; `text/plain`; same-origin-only compression (P1R-03) | Network log tests | P3 |
| NFR-SDK-07 error loop | Rate limiter (SDK §6) | Fixture | P3 |
| NFR-SDK-08 transparency | Patch strategy (SDK §3) | Contract suite | P3 |
| NFR-SDK-09/10 accuracy, sampling | `web-vitals`; seeded sampler | Fixtures | P3 |
| NFR-SRV-01…03 | `@obs/node` background sender, flush on SIGTERM | Fault injection; SPK-04 (Amplify) | P3 |
| NFR-ING-01 availability | M2/M3 profiles (DV §2) | External probe | P3 / P6 |
| NFR-ING-02 throughput | In-process pipeline (IP §4) | SPK-03 | P3 |
| NFR-ING-03/04/05 limits, backpressure, timeouts | IP §1.2–1.3 | API tests | P3 |
| NFR-ING-06 dedup | IP §5 | DB integration test; OD-04 | P3 |
| NFR-ING-07 freshness | 1 s flush + materialized views | Canary (DV §4) | P3 |
| NFR-ING-08 processing correctness | IP §4 | Corpus | P3 |
| NFR-DSH-01…06 | IP §7 | SPK-01; k6 | P4 |
| NFR-ALR-01…03 | 1m aggregates; worker evaluation | Alerting phase tests | P5 |
| NFR-REL-01…06 | SDK isolation; counted drops; spool; backups | Fault injection; restore drill | P3 / P6 |
| NFR-SEC-01…04 | Safe defaults; scans; tenant suite; secret scanning | CI (DV §5) | P3 |
| NFR-MNT-01…08 | TS strict; versioning; dependency rules; metrics | CI | P3 |
| NFR-CMP-01…06 | Browser matrix; example apps; Node 20/22 | CI + device cloud | P3 / P5 |

## 3. Validation checklist (brief §11)

| # | Check | Result |
| --- | --- | --- |
| 1 | Every major product feature has an architectural location | Yes (§1). F-RUM-10 and F-DSH-11 are deferred by priority |
| 2 | Every SDK event has a defined schema | Yes. 11 types in the JSON Schema; `validate-contracts.mjs` checks the examples |
| 3 | Every ingestion endpoint has a security model | Yes (IP §1.1, §1.4; Ingest OAS security per operation) |
| 4 | Every tenant-specific resource has an authorization boundary | Yes (API §1 min-role column, §5 permissions, URL nesting) |
| 5 | Every data category has storage and retention | Yes (DA §2 retention column, §9) |
| 6 | Every integration has a defined interface | Yes (SA §9) |
| 7 | Every NFR has a technical design consideration | Yes (§2) |
| 8 | Every major technology has a documented reason | Yes (SA §5, Phase 1 T1–T9, ADR-0005…0009) |
| 9 | The local architecture does not prevent cloud deployment | Yes (DV §2) |
| 10 | No unnecessary infrastructure | Yes: PostgreSQL, ClickHouse and optional S3 only; Redis, broker and Kubernetes behind triggers |
