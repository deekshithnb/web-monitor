# Architecture Principles and Boundaries

| Field | Value |
| --- | --- |
| Status | Phase 1 baseline. Describes **boundaries**, not an implementation. |
| Related | [Technology evaluation](technology-evaluation.md) · [Decisions](decisions/README.md) · [Product requirements](../phase-1/product-requirements.md) |

## 1. Principles applied

| # | Principle | What it means in practice | Check |
| --- | --- | --- | --- |
| P1 | Framework agnostic | Core SDK imports no framework; integrations are separate packages | NFR-MNT-06 dependency rule |
| P2 | Application agnostic | Tenant hierarchy and per-project configuration from the first schema | F-TEN-01/02 |
| P3 | Cloud agnostic | Runs on Docker Compose on one VM; no managed-service-only APIs in the core. Cloud services are allowed **behind interfaces** (object storage via the S3 API, which MinIO, R2 and GCS-interop also implement) | ADR-0001 |
| P4 | Deployment flexibility | Local (Compose) → self-hosted single node → self-hosted HA → SaaS, without code changes between them, only configuration | ADR-0001 |
| P5 | Modular | Modules with explicit interfaces inside one deployable (modular monolith); a module can become a service when a measured need appears | ADR-0001 |
| P6 | Configurable | Masking, sampling, origins, retention, schemas are data, not code | EXT-06 |
| P7 | Scalable data path | Stateless ingest, batched writes, analytical store, rollups; buffer added at a defined threshold | CAP-40 |
| P8 | Security first | Server derives tenant from the key; double scrubbing; no secrets in browsers | SEC-03, SEC-11, PRV-17 |
| P9 | Performance first | Size and main-thread budgets enforced in CI | NFR-SDK-01/02 |
| P10 | API first | Versioned HTTP APIs with OpenAPI; the dashboard uses only the public query API | EXT-07 |
| P11 | Open standards | W3C Trace Context, OTLP/HTTP, Web Vitals definitions, OIDC, OpenMetrics | ADR-0004 |
| P12 | No lock-in | Storage, notification and identity behind interfaces; full data export | EXT-03/04, PRV-39 |
| P13 | Simplicity first | Introduce Kafka, Redis, Kubernetes or microservices only when a documented trigger is met | ADR-0001, CAP-40 |

## 2. Logical boundaries

```text
 Browser apps                Server apps / any OTel SDK
 ┌──────────────────┐        ┌───────────────────────┐
 │ Core browser SDK │        │ Node server SDK / OTLP│
 │  + integrations  │        └──────────┬────────────┘
 └────────┬─────────┘                   │
          │ HTTPS (text/plain JSON, gzip)│ HTTPS (JSON / OTLP)
          ▼                              ▼
 ┌─────────────────────────────────────────────────────────────┐
 │                 Platform (modular monolith)                  │
 │  ┌───────────┐  ┌────────────┐  ┌──────────┐  ┌───────────┐  │
 │  │ Ingestion │→ │ Processing │→ │ Storage  │← │ Query API │  │
 │  └───────────┘  └────────────┘  │ adapters │  └─────┬─────┘  │
 │        ↑ config ┌────────────┐  └──────────┘        │        │
 │        └────────│ Config &   │←─────────────────────┤        │
 │                 │ tenancy    │  ┌──────────┐        │        │
 │                 └────────────┘  │ Alerting │←───────┘        │
 │                                 └────┬─────┘                 │
 └──────────────────────────────────────┼───────────────────────┘
                                        ▼
                       Notification plugins (email, Slack, webhook)
 Dashboard (web app) ──────────────► Query API + Config API
```

### A. Browser SDK

| Aspect | Definition |
| --- | --- |
| Responsibilities | Collect performance, errors, API, navigation and custom events; consent gating; client-side masking; sampling; batching; transport |
| Depends on | Browser APIs, `web-vitals`; nothing else at runtime |
| Interfaces | `init(config)`, `track`, `measure`, `captureError`, `setContext`, `startSpan`; plugin API `{ name, setup(ctx), teardown() }`; `ConsentAdapter`; `Transport`; `beforeSend` |
| Extension points | Collector plugins, framework integration packages, consent adapters, transports |
| Not responsible for | Grouping, symbolication, enrichment by IP/UA (server-side), storing secrets |

### B. Ingestion layer

| Aspect | Definition |
| --- | --- |
| Responsibilities | Receive `/v1/events` (browser and server) and `/v1/traces` (OTLP/HTTP); authenticate the key → tenant; check origin; enforce limits and quotas; decompress; validate the envelope; reject per event; hand batches to processing |
| Depends on | Config & tenancy (key lookup, cached), processing |
| Interfaces | Public HTTP API (OpenAPI); internal `accept(batch, tenant)` |
| Extension points | New endpoints per protocol (e.g. OTLP logs later) |
| Scaling | Stateless; horizontally scalable behind a load balancer |

### C. Processing layer

| Aspect | Definition |
| --- | --- |
| Responsibilities | Schema validation per type and version; normalization (UA parse, route templating, clock skew); server-side scrubbing; geo enrichment (country) with IP discarded; dedup key; error fingerprinting and symbolication; hand-off to storage |
| Depends on | Config (masking rules, schemas), source-map store, storage writer |
| Interfaces | `process(batch) → rows`; `TelemetryWriter.write(rows)` |
| Extension points | Processor chain (ordered list of pure functions per event type) |
| Scaling | First release: in-process. Later: consumer workers behind a durable buffer (CAP-40) |

### D. Storage layer

| Data | Store (recommended) | Why separate |
| --- | --- | --- |
| Tenants, users, keys, settings, alert rules | PostgreSQL | Relational, transactional, small |
| Raw telemetry (events) | ClickHouse | Append-heavy, column scans, percentiles |
| Aggregates | ClickHouse materialized views | Same engine; computed at insert |
| Issues (grouped errors) | ClickHouse (counts) + PostgreSQL (status, assignee) | Counts are analytical; workflow is transactional |
| Traces / spans | ClickHouse (separate table, shorter TTL) | Same engine, different retention |
| Alert history, audit log | PostgreSQL | Transactional, low volume |
| Source maps, exports, spill files | Object storage (S3 API) or local disk | Blobs |

Interfaces: `TelemetryWriter`, `TelemetryReader` (query by typed request objects, never raw SQL from the API), `ConfigRepository`, `BlobStore`.

### E. Dashboard and API layer

| Aspect | Definition |
| --- | --- |
| Responsibilities | Authentication (OIDC/local), RBAC, org/project/environment management, query API for views, filtering, issue workflow, configuration UI, alert rules UI |
| Depends on | Query API, Config API |
| Interfaces | `/v1/query/*`, `/v1/config/*` (OpenAPI); the dashboard has no privileged path |
| Extension points | Widgets (Could, F-DSH-11) |

### F. Integration layer

| Category | Boundary | First release |
| --- | --- | --- |
| Frontend frameworks | Separate npm packages over the core plugin API | Next.js, React (Should) |
| Backend tracing | OTLP/HTTP receiver | Should |
| OpenTelemetry | Standard formats in and out; no custom tracing protocol | Should |
| Notification providers | `NotificationChannel.send(alert)` | Email, Slack, webhook (Should) |
| Identity providers | OIDC configuration | Should |
| Cloud infrastructure | Docker images; S3-API blob store; no cloud SDK in core | Must |
| Data storage | `TelemetryWriter/Reader` adapters | ClickHouse (Must), second adapter Could |

## 3. Cross-cutting rules

1. Tenant id is resolved once at ingest from the credential and travels with every row; queries require a tenant scope (SEC-11, SEC-13).
2. Every boundary uses versioned contracts: event `schema`, `/v1` APIs (NFR-MNT-02/03).
3. Every drop or rejection is counted by reason (NFR-REL-03).
4. The platform monitors itself through OpenMetrics and structured logs (NFR-MNT-07).
