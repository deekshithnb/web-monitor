# PH2-01 – System Architecture

| Field | Value |
| --- | --- |
| Work item | PH2-01 |
| Status | Proposed architecture (no Phase 1 decision has been signed off yet; see [assumptions-and-open-decisions.md](assumptions-and-open-decisions.md)) |
| Inputs | [Phase 1](../phase-1/README.md), [architecture principles](../architecture/architecture-principles.md), [technology evaluation](../architecture/technology-evaluation.md), ADR-0001…0004 |

Package and product names use the placeholder scope `@obs/` until OQ-01 (product name) is answered.

## 1. Architecture overview

The product has three deliverable groups:

1. **SDKs.** npm packages that customers install:
   - `@obs/browser`, the core browser SDK, with optional framework integrations;
   - `@obs/node` for server-side code;
   - any OpenTelemetry SDK, through OTLP.
2. **Platform.** **One deployable Node.js service** (a modular monolith, ADR-0001). It is started in one or more *roles*:

   | Role | Runs |
   | --- | --- |
   | `ingest` | Telemetry ingestion API with the in-process processing pipeline |
   | `api` | Platform API: auth, management and queries; also serves the dashboard bundle |
   | `worker` | Scheduled jobs: retention enforcement, issue roll-up, deletions, alert evaluation (later phase) |
   | `all` | All three, for local and single-server use |

3. **Dashboard.** A single-page web app built as static files. In single-server mode the platform serves it. It can also be served from any static host or CDN.

Storage (ADR-0002):

| Store | Holds |
| --- | --- |
| **PostgreSQL** | Tenants, users, keys, configuration, issue workflow, alerts, audit |
| **ClickHouse** | Telemetry and aggregates |
| **Blob store** (local disk or S3 API) | Source maps, exports, spool files |

The first release has **no broker, no Redis and no Kubernetes**. The triggers for introducing each are in [§8](#8-scalability-strategy).

## 2. System components and responsibilities

| # | Component | Responsibilities | Not responsible for | Phase 1 refs |
| --- | --- | --- | --- | --- |
| C1 | **Browser SDK** (`@obs/browser` on `@obs/core`) | Collect vitals, navigation, resource summary, long tasks, JS/resource errors, fetch/XHR, custom events/metrics; consent gating; client-side masking; sampling; batching; transport; trace header propagation | Grouping, symbolication, enrichment from IP or user agent, any secret | F-RUM, F-ERR-01…07/09/12, F-API-01…09, F-CEV, F-SDK-01…05 |
| C2 | **Framework integrations** (`@obs/react`, `@obs/nextjs`, `@obs/vue`, `@obs/angular`) | Route templates from the router, error boundaries and handlers, idempotent mounting, Next.js server instrumentation | Anything the core already does | F-ERR-06, F-SDK-07, NFR-CMP-03…05 |
| C3 | **Server SDK** (`@obs/node` on `@obs/core`) | Server errors, outbound HTTP timing, framework hooks; non-blocking background sender | Tracing internals (delegated to OpenTelemetry where used) | F-API-10, F-SDK-06 |
| C4 | **Ingestion module** (`ingest` role) | Endpoints `/v1/ingest/events`, `/v1/traces`, `/v1/sdk-config/{key}`, `/v1/sourcemaps`; resolve credential → tenant; origin check; rate limits and quotas; size and decompression limits; envelope validation; per-event rejection; enqueue | Long-running work; querying | F-DAT-02, SEC-01…06, CAP-20…30 |
| C5 | **Processing module** (in the `ingest` process) | Ordered processor chain: validate → normalize → scrub → enrich → dedup → sample (server-side) → fingerprint → route → batch-write; spool on store failure | Aggregation maths (done by ClickHouse materialized views) | F-DAT-02, PRV-17, CAP-26 |
| C6 | **Storage adapters** | `TelemetryWriter`/`TelemetryReader` (ClickHouse), `ConfigRepository` (PostgreSQL), `BlobStore` (disk or S3) | Business rules | EXT-03, F-INT-04 |
| C7 | **Platform API** (`api` role) | Authentication (OIDC/local), sessions, RBAC, organization/project/application/environment/key/member management, project settings, query endpoints, issue workflow, audit log | Telemetry ingestion | F-TEN, F-DSH (server side), SEC-05…16 |
| C8 | **Query module** (inside C7) | Typed query objects → tenant-scoped ClickHouse SQL; route long ranges to aggregates; guards; cache | Raw SQL from clients | NFR-DSH-01…06, SEC-13 |
| C9 | **Worker** (`worker` role) | Retention enforcement for configuration data, data-subject and tenant deletions, issue state updates, usage metering; alert evaluation later | Request serving | PRV-37/38, F-TEN-08, F-ALR (later) |
| C10 | **Dashboard** (static SPA) | Organization/project picker, overview, vitals, errors, API, server, traces, filters, settings, members | Data access other than the public Platform API | F-DSH |
| C11 | **External integrations** | OIDC providers, notification channels (later), S3-compatible blob storage, OTLP senders | — | F-INT |

## 3. Architecture boundaries and communication

| From → To | Protocol | Contract | Auth | Sync / async |
| --- | --- | --- | --- | --- |
| Browser SDK → Ingest | HTTPS POST, `text/plain` JSON (no preflight), optional same-origin proxy | [telemetry-batch.v1.schema.json](contracts/schemas/telemetry-batch.v1.schema.json), [ingest-api.v1.yaml](contracts/openapi/ingest-api.v1.yaml) | Public key `pk_` in the body; origin allowlist | Fire-and-forget (`sendBeacon` / `fetch keepalive`) |
| Browser SDK → Ingest (config) | HTTPS GET `/v1/sdk-config/{pk}` | Same OpenAPI | Public key; cacheable | Async at init; cached in memory |
| Server SDK / proxy → Ingest | HTTPS POST JSON | Same schema | `Authorization: Bearer sk_…` | Background batches |
| OTel SDKs → Ingest | OTLP/HTTP (`/v1/traces`, protobuf or JSON) | OTLP 1.x | `Authorization: Bearer sk_…` | Background batches |
| Ingest → Processing | In-process function call over a bounded in-memory queue | `ProcessorChain.process(batch)` | Trusted (same process) | Async (queue) |
| Processing → ClickHouse | ClickHouse HTTP interface, `INSERT … FORMAT JSONEachRow`, batched | [data architecture §6](data-architecture-and-event-schemas.md#6-analytical-schema-clickhouse) | Service user with INSERT rights only | Batched, async |
| Ingest/API → PostgreSQL | PostgreSQL protocol (pool) | [data architecture §5](data-architecture-and-event-schemas.md#5-relational-schema-postgresql) | Service user; RLS (Should) | Sync |
| Dashboard → Platform API | HTTPS JSON, same origin | [platform-api.v1.yaml](contracts/openapi/platform-api.v1.yaml) | Session cookie + CSRF header | Sync |
| Automation → Platform API | HTTPS JSON | Same | `Authorization: Bearer pat_…` | Sync |
| Platform API → ClickHouse | HTTP interface, parameterized queries | Query module | Service user with SELECT rights only | Sync |
| Platform API → OIDC IdP | OIDC authorization code + PKCE | OIDC 1.0 | Client credentials | Sync redirects |

**Boundary rules:**

1. Only the ingestion module accepts telemetry. Only the Platform API serves data.
2. The dashboard is a pure API client and has no private endpoints.
3. Processing is reachable only through `ProcessorChain`. It can later move behind a broker without changing C4's or C1's contracts (CAP-41).
4. Module dependency direction is enforced in CI (NFR-MNT-06): `ingest → processing → storage`, `api → query → storage`, and nothing points back toward HTTP.

## 4. Architecture style evaluation

| Criterion | Modular monolith (roles) | Service-oriented (3–4 coarse services) | Microservices |
| --- | --- | --- | --- |
| Development effort | **Lowest**: one repo, one build, shared types | Medium: separate builds, internal APIs | Highest: many contracts, versioning between services |
| Deployment | One image; Compose for single node | Several images | Orchestrator realistically required |
| Scaling | Per role (`ingest` instances scale separately from `api`) | Per service | Per service |
| Operations | One process to monitor (several when scaled) | Moderate | High: tracing between services, service discovery |
| Failure isolation | Per role when roles are split across processes | Good | Best |
| Extensibility | Modules + plugin interfaces | Good | Good, with high coordination cost |
| Fit for 2–4 engineers (AS-06) | **Good** | Acceptable | Poor |

**Recommendation:** a modular monolith with process roles, as already proposed in ADR-0001 and refined here with the `worker` role.

## 5. Technology choices (summary)

| Concern | Choice (proposed) | Reason | Source |
| --- | --- | --- | --- |
| Language / runtime | TypeScript, Node.js 22 LTS | One language; shared contracts | T1 |
| HTTP framework | **Fastify 5** | Fast; JSON-schema validation built in (shares our schemas); hooks for auth and rate limiting; mature | New (this doc); alternatives Express (slower, no schema-first), Hono (good, smaller plugin ecosystem) |
| Schema validation | JSON Schema 2020-12 + **Ajv** (compiled validators) | Same schemas for SDK tests, ingest and documentation | [ADR-0006](../architecture/decisions/0006-event-schema-design.md) |
| Analytical store | ClickHouse (current LTS release at Phase 3 start) | T2 | ADR-0002 |
| Relational store | PostgreSQL 16+ | T3 | ADR-0002 |
| Migrations | Plain SQL files with a small runner (e.g. `node-pg-migrate` for PostgreSQL; ordered `.sql` for ClickHouse) | Reviewable SQL; works for both stores | Deployment doc |
| Dashboard | React 19 + Vite SPA; charts with Apache ECharts | Team skills (pilot is React); static output; ECharts handles large time series | T10 deferred item, decided here as Proposed |
| Auth | OIDC (`openid-client`), local accounts (Argon2id), server-side sessions in PostgreSQL | [ADR-0008](../architecture/decisions/0008-authentication-strategy.md) | — |
| Packaging | Docker image + Compose | [ADR-0009](../architecture/decisions/0009-deployment-model.md) | — |
| Monorepo | npm workspaces (pnpm optional) + TypeScript project references | Fewest tools; already npm | [ADR-0005](../architecture/decisions/0005-sdk-packaging.md) |

## 6. Architecture diagrams

All diagrams are Mermaid and live in this document only, so there is a single copy to maintain.

### 6.1 System context

```mermaid
flowchart LR
  user([End user's browser]) -->|telemetry| P
  apps[Customer web apps<br/>with @obs/browser] -->|batches| P
  srv[Customer servers<br/>@obs/node / OpenTelemetry] -->|events, OTLP| P
  eng([Engineers / admins]) -->|dashboard| P
  P[[Observability Platform]] -->|login| idp[(OIDC identity provider)]
  P -->|notifications - later| notif[(Email / Slack / webhooks)]
  P -->|source maps, exports| blob[(Blob storage)]
  ops([Platform operator]) -->|metrics, health| P
```

### 6.2 High-level components

```mermaid
flowchart TB
  subgraph Clients
    BSDK[Browser SDK<br/>@obs/core + @obs/browser]
    FW[Framework integrations<br/>react / nextjs / vue / angular]
    NSDK[Server SDK @obs/node]
    OTEL[Any OpenTelemetry SDK]
    DASH[Dashboard SPA]
  end
  subgraph Platform["Platform (one image, roles)"]
    subgraph ING["role: ingest"]
      IAPI[Ingestion API] --> Q[(bounded queue)] --> PROC[Processor chain] --> W[TelemetryWriter]
      PROC -.store down.-> SPOOL[(local spool)]
    end
    subgraph API["role: api"]
      PAPI[Platform API] --> AUTH[Auth + RBAC]
      PAPI --> QRY[Query module]
      PAPI --> CFG[Config module]
    end
    subgraph WRK["role: worker"]
      JOBS[Retention, deletion,<br/>issue roll-up, metering]
    end
  end
  FW --> BSDK
  BSDK --> IAPI
  NSDK --> IAPI
  OTEL --> IAPI
  DASH --> PAPI
  W --> CH[(ClickHouse)]
  QRY --> CH
  CFG --> PG[(PostgreSQL)]
  AUTH --> PG
  IAPI -->|key lookup, cached| PG
  JOBS --> PG
  JOBS --> CH
  PROC --> BLOB[(Blob store)]
```

### 6.3 Browser SDK

```mermaid
flowchart LR
  subgraph Collectors["Collectors (integrations)"]
    V[webVitals] --- N[navigation] --- R[resources] --- L[longTasks]
    E[errors] --- RE[resourceErrors] --- H[http: fetch+xhr] --- C[custom]
  end
  Collectors -->|emit EventDraft| B[Event builder<br/>ids, ts, context]
  B --> CG{Consent gate}
  CG -->|denied| X[drop + clear]
  CG -->|granted| S{Sampler}
  S --> M[Masking + attribute rules]
  M --> P[Processors<br/>beforeEvent hooks]
  P --> RL[Rate limiter /<br/>error-loop guard]
  RL --> QU[(Bounded queue)]
  QU --> BA[Batcher<br/>50 events / 64 KB / 5 s / pagehide]
  BA --> BS[beforeSend]
  BS --> T[Transport<br/>sendBeacon / fetch keepalive]
  T -->|429/5xx/network| RT[Retry ≤2, backoff]
  CFGL[Remote config loader] -.-> S & M & Collectors
```

### 6.4 Telemetry ingestion workflow

```mermaid
sequenceDiagram
  participant SDK as Browser SDK
  participant PX as Same-origin proxy (optional)
  participant IN as Ingest API
  participant KC as Key cache (PG-backed)
  participant Q as Queue
  SDK->>PX: POST batch (text/plain, pk_ in body)
  PX->>IN: forward + Bearer sk_ (or SDK→IN directly)
  IN->>IN: size / decompression limits
  IN->>KC: resolve key → org, project, settings
  KC-->>IN: tenant + limits (TTL 60 s)
  IN->>IN: origin check (pk only), rate limit, quota
  IN->>IN: validate envelope (Ajv)
  alt invalid envelope
    IN-->>SDK: 400 problem+json
  else over limit
    IN-->>SDK: 429 Retry-After
  else ok
    IN->>Q: enqueue valid events
    IN-->>SDK: 202 {accepted, rejected[]}
  end
```

### 6.5 Event processing workflow

```mermaid
flowchart LR
  Q[(queue)] --> V[1 validate type schema]
  V -->|invalid| RJ[count rejection by reason]
  V --> NO[2 normalize<br/>skew, units, route template]
  NO --> SC[3 scrub<br/>MASK rules]
  SC --> EN[4 enrich<br/>UA parse, country, IP dropped]
  EN --> DD[5 dedup<br/>event_id LRU]
  DD --> SA[6 server sampling / quota]
  SA --> FP[7 error fingerprint]
  FP --> RO[8 route by type]
  RO --> BW[9 batch writer<br/>≥1000 rows or 1 s]
  BW --> CH[(ClickHouse raw tables)]
  CH -->|materialized views| AG[(1-minute aggregates)]
  BW -.failure.-> SP[(spool file)] -.replay.-> BW
```

### 6.6 Dashboard query workflow

```mermaid
sequenceDiagram
  participant D as Dashboard
  participant A as Platform API
  participant Z as AuthZ
  participant QM as Query module
  participant C as Cache (in-process)
  participant CH as ClickHouse
  D->>A: GET /api/v1/projects/{id}/vitals?range=7d&env=production
  A->>Z: session → user → can(project:read)?
  Z-->>A: TenantScope {org, project}
  A->>QM: VitalsQuery(scope, filters, range)
  QM->>QM: pick source (raw ≤ retention, else 1m/1h aggregates)
  QM->>C: key = hash(scope, query)
  alt hit (<60 s)
    C-->>QM: result
  else miss
    QM->>CH: parameterized SQL (org_id, project_id bound)
    CH-->>QM: rows
    QM->>C: store
  end
  QM-->>A: typed result (+ sampling weight applied)
  A-->>D: 200 JSON
```

### 6.7 Authentication workflow

```mermaid
sequenceDiagram
  participant U as User browser
  participant A as Platform API
  participant I as OIDC IdP
  participant PG as PostgreSQL
  U->>A: GET /auth/login?org=acme
  A->>A: create state, nonce, PKCE verifier (short-lived cookie)
  A-->>U: 302 to IdP authorize
  U->>I: authenticate (MFA at IdP)
  I-->>U: 302 /auth/callback?code&state
  U->>A: callback
  A->>I: exchange code + verifier
  I-->>A: id_token, access_token
  A->>A: verify id_token (iss, aud, nonce, exp)
  A->>PG: upsert user, check membership / invitation
  A->>PG: create session (random id, hashed)
  A-->>U: Set-Cookie obs_session (HttpOnly, Secure, SameSite=Lax) + CSRF token
```

### 6.8 Multi-tenant data flow

```mermaid
flowchart TB
  subgraph Ingest
    K[credential pk_/sk_] -->|lookup| T{{org_id, project_id<br/>from api_keys row}}
    P[payload resource.app / env] -->|resolved within project| AE{{application_id, environment_id}}
    T --> ROW[row: org_id, project_id, application_id, environment_id, ...]
    AE --> ROW
    PIDS[org/project ids in payload] -.ignored.-> X((discarded))
  end
  ROW --> CH[(ClickHouse<br/>ORDER BY org_id, project_id, ...)]
  subgraph Read
    S[session / PAT] --> M[memberships + roles]
    M --> SC{{TenantScope}}
    SC --> QB[Scoped query builder<br/>WHERE org_id = {org} AND project_id IN {projects}]
  end
  QB --> CH
```

### 6.9 Future distributed deployment

```mermaid
flowchart LR
  LB1[Load balancer<br/>ingest.example.com] --> I1[platform role=ingest] & I2[platform role=ingest] & I3[platform role=ingest]
  I1 & I2 & I3 --> BR[(Broker: Redpanda / NATS<br/>only after CAP-40 trigger)]
  BR --> PW1[platform role=processor] & PW2[platform role=processor]
  PW1 & PW2 --> CHC[(ClickHouse cluster<br/>replicated + sharded, Keeper)]
  LB2[Load balancer<br/>app.example.com] --> A1[platform role=api] & A2[platform role=api]
  A1 & A2 --> CHC
  A1 & A2 --> PGH[(PostgreSQL primary + replica)]
  I1 & I2 & I3 --> PGH
  WK[platform role=worker<br/>leader via PG advisory lock] --> PGH & CHC
  CDN[CDN] --> DS[Dashboard static files]
  I1 & A1 --> OBJ[(S3-compatible storage)]
```

The `processor` role exists only once a broker is introduced. Before that, processing runs inside `ingest`.

## 7. Communication patterns

| Pattern | Where | Why |
| --- | --- | --- |
| Fire-and-forget batching | SDK → ingest | Never block the host page; browser lifecycle constraints |
| Request/response with partial success | Ingest response `202 {accepted, rejected[]}` | One bad event must not drop a batch (CAP-29) |
| In-process queue + worker loop | Ingest → processing | Simplicity; the replaceable boundary is `ProcessorChain` |
| Batched writes | Processing → ClickHouse | Avoids too many small parts (CAP-R1) |
| Materialized views | Raw → aggregates | Aggregation at insert time; no separate aggregation service |
| Cached configuration reads | Ingest key/settings cache (TTL 60 s, invalidated on change through PostgreSQL `LISTEN/NOTIFY`) | Avoids a PostgreSQL query per request, without Redis |
| Leader election | Worker jobs via a PostgreSQL advisory lock | Multiple worker instances never run the same job twice |

## 8. Scalability strategy

| Stage | Trigger (measured) | Change | Contract impact |
| --- | --- | --- | --- |
| S0 Local / small / medium | Default | `role=all`, one PostgreSQL, one ClickHouse | — |
| S1 Split roles | Ingest CPU > 60% sustained, or API latency affected by ingest | Run `ingest` and `api` as separate processes or containers | None |
| S2 Scale ingest | Design EPS beyond one instance (CAP-V6 measures the per-instance limit) | N × `ingest` behind a load balancer; exact rate limits need shared state ([OD-05](assumptions-and-open-decisions.md)) | None |
| S3 Durable buffer | CAP-40 trigger (design EPS > 5,000, zero-loss requirement, or processing must scale independently) | Add broker; `ingest` publishes, `processor` consumes | None for SDKs or APIs |
| S4 ClickHouse cluster | Single-node insert or query limits (NFR-DSH-01 missed) | Replication + sharding by `cityHash64(org_id, project_id)` | None |
| S5 SaaS | OQ-03 | Multi-org sign-up, quotas, billing, region label | Additive APIs |

## 9. Extension points

| Extension point | Interface | Documented in |
| --- | --- | --- |
| SDK collectors / plugins | `Integration { name, setup(ctx) }` | [SDK §4](sdk-architecture.md#4-plugin-and-extension-system) |
| SDK consent providers | `ConsentAdapter` | SDK §2.4 |
| SDK transport | `Transport` | SDK §6 |
| Event types | Schema registry entry + processor + table route | [Data §3](data-architecture-and-event-schemas.md#3-schema-versioning) |
| Processing stages | `Processor { name, appliesTo, process(event, ctx) }` | [Ingestion §4](ingestion-and-processing-architecture.md#4-processing-architecture) |
| Storage | `TelemetryWriter`, `TelemetryReader`, `ConfigRepository`, `BlobStore` | Data §8 |
| Identity providers | OIDC configuration per organization | [API §3](api-and-multi-tenant-architecture.md#3-authentication-architecture) |
| Notification channels | `NotificationChannel.send(alert)` (alerting phase) | ADR-0001 principle; designed in a later phase |
| Authorization policies | Permission strings + role → permission map | API §5 |

## 10. Architectural trade-offs

| Decision | Benefit | Cost |
| --- | --- | --- |
| Modular monolith | Fast delivery, simple operations | Boundaries need tooling; one bad module can crash a role process |
| No broker initially | No extra infrastructure | Crash of an ingest process loses its in-memory queue (≤ about 2 s of accepted events, see [ingestion §3](ingestion-and-processing-architecture.md#3-reliability-and-delivery-semantics)) |
| ClickHouse + PostgreSQL | Each store fits its workload | Two databases for operators (AS-07) |
| Aggregates via materialized views | No aggregation service; fresh data | Duplicates that slip past dedup are counted in aggregates until the raw data merges (bounded, see Ingestion §5) |
| `text/plain` beacons | No CORS preflight | No compression cross-origin; key travels in the body (public key only) |
| Static SPA dashboard | Any host, CDN-friendly | No server-side rendering (not needed for an authenticated tool) |

## 11. Risks and limitations

| ID | Risk / limitation | Mitigation |
| --- | --- | --- |
| AR-01 | Single-process crash loses queued events | Small queue (time-bounded flush), graceful drain on SIGTERM, spool on store errors; broker at S3 |
| AR-02 | ClickHouse operations skills | Single-node default; documented runbooks; managed ClickHouse acceptable behind the same adapter |
| AR-03 | Exact rate limits across multiple ingest instances need shared state | Per-instance buckets sized N-way in S2; Redis/Valkey only if measured error is unacceptable (OD-05) |
| AR-04 | Dedup across instances is eventual | ReplacingMergeTree + per-instance LRU; documented accuracy (OD-04) |
| AR-05 | Phase 1 decisions not signed off | All Phase 2 decisions are **Proposed**; P3 prerequisite PR-01 |
| AR-06 | Hypothetical capacity | Spikes SPK-01/02 before the Phase 3 storage schema is final |
