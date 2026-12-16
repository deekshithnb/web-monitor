# Technology Evaluation

| Field | Value |
| --- | --- |
| Status | Phase 1 recommendations. Decisions that must be made now are recorded as ADRs in [decisions/](decisions/README.md). The rest stay recommendations until Phase 2 spikes confirm them. |
| Inputs | [Capacity baseline](../phase-1/capacity-and-volume-baseline.md), [NFRs](../phase-1/non-functional-requirements.md), [principles](architecture-principles.md) |

Each section follows the same structure:

1. problem
2. alternatives
3. advantages and disadvantages
4. operational complexity
5. scalability
6. cost
7. lock-in
8. recommendation
9. conditions that would change the recommendation

Claims marked **(verify)** are based on general experience rather than measurement in this project. They are scheduled for a Phase 2 spike.

## T1. Language and runtime (SDK, services)

**Problem:** we need one language for the browser SDK, and a runtime for the ingest, query and alert services.

| Option | Advantages | Disadvantages |
| --- | --- | --- |
| **TypeScript everywhere (Node.js 22 LTS services)** | One language and shared types/schemas between SDK, ingest and dashboard; the team already uses it (R1, R2); a large ecosystem (ClickHouse and Postgres clients, OIDC) | Single-threaded per process. CPU-heavy work such as symbolication and decompression needs worker threads or more processes |
| Go services + TypeScript SDK | High throughput per core; small static binaries | Two languages; schemas duplicated or generated |
| Rust services | Best efficiency | Slowest development; small team skill pool |

- **Operations:** Node is low effort, since one runtime serves the whole stack.
- **Scalability:** ingest is stateless, so it scales horizontally. At the "medium" profile (~600 EPS) one Node process is ample **(verify, CAP-V6)**.
- **Cost:** lowest development cost.
- **Lock-in:** none.

**Recommendation:** TypeScript with Node.js 22 LTS.

**Change if:** load tests show ingest CPU cost per event makes the "large" profile (~8,700 EPS) need more than about 8 vCPU. In that case, rewrite only the ingest module in Go behind the same HTTP contract.

## T2. Analytical store for raw telemetry and aggregates

**Problem:** append-heavy event data (CAP §3, up to hundreds of millions of rows per day at enterprise scale). Queries are percentiles and group-bys over time ranges with tenant filters. Data is retained per class with automatic expiry.

| Option | Advantages | Disadvantages | Ops complexity | Scalability | Cost | Lock-in |
| --- | --- | --- | --- | --- | --- | --- |
| **ClickHouse (open source, Apache 2.0)** | Column store built for this workload; fast `quantile*` functions; materialized views for rollups; TTL per table and column; high compression (CAP-04) | Different update/delete model (mutations are expensive, so deletions must be designed, PRV-37); joins are weaker; another database to operate | Medium: single binary, but merges and parts need understanding | Single node → replicated/sharded cluster | Low (self-hosted); managed offerings exist | Low: SQL, open source, multiple managed vendors |
| PostgreSQL + TimescaleDB | One database for everything; mature; hypertables, continuous aggregates, compression | Percentile queries over large ranges are slower than a column store **(verify)**; TimescaleDB's community licence (TSL) limits some SaaS uses | Low | Good to "medium/large"; scaling out is harder | Low | Licence restrictions for SaaS (check before choosing) |
| MongoDB (prototype) | Already used in R1; flexible documents; TTL indexes | Row storage, so percentiles mean scanning documents; aggregation pipeline is slow for analytics at scale; prototype limits queries to 50,000 events | Low (Atlas) | Poor for analytical scans | Atlas costs rise with storage and IOPS | SSPL licence; Atlas-specific features |
| Elasticsearch / OpenSearch | Full-text search on error messages; good aggregations | Heavy memory use; percentiles approximate; cluster operations are demanding | High | Good, at high cost | High (RAM) | OpenSearch: low |
| Apache Druid / Pinot | Real-time OLAP at very large scale | Many components (brokers, historicals, deep storage); overkill below enterprise | High | Very high | Medium-high | Low |
| BigQuery / Snowflake / managed warehouse | No operations | Cloud lock-in; query-cost pricing makes dashboards expensive; not self-hostable | None | Very high | Variable, often high for dashboards | High |

**Recommendation:** ClickHouse for raw events, spans and aggregates (proposed in [ADR-0002](decisions/0002-storage-split.md)).

- Keep the storage interfaces `TelemetryWriter`/`TelemetryReader` (EXT-03), so that a **PostgreSQL + TimescaleDB adapter** remains possible for the smallest installs, where one database is a real simplification.
- Move the prototype off MongoDB once Phase 2 storage lands. MongoDB stays acceptable for demos only.

**Change if:**

- the Phase 2 spike (TE-4, 50 M events) misses NFR-DSH-01 on ClickHouse;
- operating ClickHouse proves too costly for target customers. In that case, make PostgreSQL + TimescaleDB the default and ClickHouse the scale option.

## T3. Configuration and account storage

**Problem:** organizations, projects, keys, users, roles, alert rules, audit log and issue workflow. The data is relational and transactional with low volume.

| Option | Advantages | Disadvantages |
| --- | --- | --- |
| **PostgreSQL** | Constraints, transactions, row-level security available, mature migrations tooling, runs everywhere | One more service next to ClickHouse |
| ClickHouse only | One database | No transactions or unique constraints; poor for mutable configuration |
| SQLite | Zero operations for local/single node | No multi-instance writes; HA impossible |
| MongoDB | Flexible | Weaker relational integrity for RBAC and keys |

**Recommendation:** PostgreSQL 16+ ([ADR-0002](decisions/0002-storage-split.md)).

**Change if:** a "desktop/dev-only" edition is wanted. SQLite behind the same repository interface could then serve it.

## T4. Message buffering between ingest and storage

**Problem:** absorb bursts and outages between ingest and storage without losing data.

| Option | Advantages | Disadvantages | When it fits |
| --- | --- | --- | --- |
| **In-process bounded queue + batch flush + local disk spill** | No extra infrastructure; lowest latency; simple | Data on one node until flushed; limited outage tolerance (NFR-REL-04: ≥ 15 min) | Small, medium, early large |
| Redpanda / Apache Kafka | Durable, replayable, decouples processing; scales very far | Significant operations; overkill below ~5,000 EPS | Large and enterprise |
| NATS JetStream | Lighter than Kafka; durable streams | Smaller ecosystem for analytics connectors | Middle ground |
| Redis Streams | Simple if Redis is already present | Memory-bound; durability depends on configuration | Small HA setups |
| Cloud queues (SQS, Pub/Sub) | No operations | Cloud lock-in (violates P3 if core) | Only behind an adapter |
| ClickHouse async inserts / Buffer engine | Server-side batching without extra service | Not a durable buffer for store outages | Complements the in-process queue |

**Recommendation:** no broker in the first release. Use an in-process queue, ClickHouse async inserts and a local spill file. Put the hand-off behind `TelemetryWriter` so a broker can be added without changing the SDK or the API (CAP-41).

**Change when:** any trigger in CAP-40 is met:

- design EPS above 5,000;
- outage tolerance or a zero-loss requirement beyond what the spill file covers;
- processing must scale separately from ingest.

The preferred broker is then Redpanda (Kafka API, so not tied to one vendor) or NATS JetStream for lighter setups.

## T5. Architecture style

**Problem:** deliver many modules (ingest, processing, query, config, alerting, dashboard) with a small team, without blocking later scale.

| Option | Advantages | Disadvantages |
| --- | --- | --- |
| **Modular monolith** (one deployable with process roles: `--role=ingest,query,alerts,all`) | One build, one deploy, shared types; can run ingest-only instances for scaling; easy local development | Module boundaries must be enforced by tooling, not by the network |
| Microservices from the start | Independent scaling and deploys | Network contracts, service discovery, distributed debugging; slows a small team considerably |

**Recommendation:** modular monolith with role flags ([ADR-0001](decisions/0001-modular-monolith.md)). Module boundaries are enforced with dependency rules in CI (NFR-MNT-06).

**Change if:** a module needs a different runtime, scaling or release cadence that role flags cannot give. Symbolication workers are a likely first candidate.

## T6. Tracing and correlation standard

**Problem:** correlate browser actions with backend work across any customer stack.

| Option | Advantages | Disadvantages |
| --- | --- | --- |
| **W3C Trace Context + OTLP/HTTP ingestion** | Works with any OpenTelemetry backend SDK; no proprietary headers; customers can dual-ship | OTLP parsing (protobuf) adds work; browser OTel SDK is heavy |
| Proprietary headers/format | Simple | Lock-in; no ecosystem |
| Full OpenTelemetry JS web SDK in the browser | Standard instrumentation | Its size exceeds the NFR-SDK-01 budget by a large margin **(verify)** |

**Recommendation:** emit W3C `traceparent` from our own lightweight browser code and accept OTLP/HTTP from servers ([ADR-0004](decisions/0004-open-standards-tracing.md)). Do not bundle the OTel web SDK into the core. An optional OTel bridge package is a Could.

**Change if:** the OTel browser SDK reaches a size within the budget.

## T7. Browser metric collection

**Problem:** accurate Web Vitals across browsers.

| Option | Advantages | Disadvantages |
| --- | --- | --- |
| **`web-vitals` (Google, Apache 2.0)** | Reference implementation of the metric definitions, attribution build, kept up to date with spec changes | One dependency (~2–3 KB gzip for the attribution build **(verify)**) |
| Own implementation | No dependency | High risk of diverging from Chrome's definitions (NFR-SDK-09) |
| Build on an existing third-party browser SDK | Feature-rich | Size and coupling to another product's data model; the pilot is moving away from its earlier SDK |

**Recommendation:** `web-vitals` (attribution build) as the only runtime dependency of the core SDK. Prototype evidence: the full prototype bundle including it is 7.2 KB gzip.

## T8. Caching and coordination (Redis)

**Problem:** cache dashboard queries; coordinate alert evaluation across instances; distributed rate limits.

| Option | Advantages | Disadvantages |
| --- | --- | --- |
| **In-process caches + PostgreSQL advisory locks** (first release) | No extra service; enough for one or two instances | Per-instance rate limits are approximate |
| Redis / Valkey | Shared cache and limits; fast | Another service to run and secure |

**Recommendation:** no Redis in the first release.

**Add Valkey/Redis when:** more than 2 ingest instances need exact shared rate limits, or cache hit ratio across instances becomes the bottleneck for NFR-DSH-01.

## T9. Packaging and deployment

| Option | Advantages | Disadvantages |
| --- | --- | --- |
| **Docker images + Docker Compose (local, single node)** | Reproducible; cloud agnostic; simplest self-hosting | Manual HA |
| Kubernetes + Helm | Standard for HA and scaling | Heavy for small customers and for the team now |
| Platform-specific (Vercel, Netlify, Lambda) | Easy demos | Serverless instances do not share memory (seen with the prototype on Vercel: in-memory storage split across instances); stateful stores impossible |

**Recommendation:** Docker images and a Compose file first. A Helm chart is a later deliverable when an HA customer needs it. Serverless hosting is suitable for demos only, and only with an external database.

## T10. Decisions deliberately deferred

| Topic | Why not now | Decide in |
| --- | --- | --- |
| Dashboard UI framework and chart library | No UI work in Phase 1; depends on the widget model (F-DSH-11) | Dashboard phase |
| OIDC library and session store | Depends on T3 and hosting model | Auth phase |
| Source-map storage format | Depends on F-ERR-08 priority | Processing phase |
| Licence (open source / open core) | Business decision (OQ-02) | Before first public release |
