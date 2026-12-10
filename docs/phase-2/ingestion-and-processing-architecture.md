# PH2-04 – Ingestion and Processing Architecture

| Field | Value |
| --- | --- |
| Work item | PH2-04 |
| Status | Proposed |
| Contract | [contracts/openapi/ingest-api.v1.yaml](contracts/openapi/ingest-api.v1.yaml) |
| Phase 1 inputs | CAP-20…42, NFR-ING-*, NFR-REL-*, PRV-17, SEC-01…06, SEC-11, F-DAT-02/04, EXT-02/03 |

## 1. Ingestion API

### 1.1 Endpoints

The recommended host is `ingest.<platform-domain>`, separate from the dashboard and API host. That keeps ingest CORS and cookies apart from the dashboard (no cookies are ever sent to ingest).

| Method + path | Purpose | Auth | Body | Success |
| --- | --- | --- | --- | --- |
| `POST /v1/ingest/events` | Telemetry batches from browser and server SDKs | Browser: `key` (pk) in body + Origin check. Server/proxy: `Authorization: Bearer sk_…` (scope `ingest:events`) | Batch v1 ([schema](contracts/schemas/telemetry-batch.v1.schema.json)); `text/plain` or `application/json`; optional `Content-Encoding: gzip` (same-origin or server only) | `202` + `IngestResult` |
| `POST /v1/traces` | OTLP/HTTP traces (path per the OTLP spec) | `Bearer sk_…` (scope `ingest:traces`); resource attributes `obs.app` and `deployment.environment` map to app/env | `application/x-protobuf` or `application/json` (OTLP 1.x) | `200` + `ExportTraceServiceResponse` (`partial_success` per the OTLP spec) |
| `GET /v1/sdk-config/{publicKey}` | Remote SDK configuration (sampling, masking rules, exclusions, collector switches, kill switch) | Public key in the path; Origin check | — | `200` + `ETag`, `Cache-Control: public, max-age=300` |
| `POST /v1/sourcemaps` | Upload source maps per release (CI) | `Bearer sk_…` scope `sourcemaps:write` | `multipart/form-data` (release, files) | `201` |
| `GET /v1/ingest/limits` | Current limits and quota for the credential (diagnostics) | `Bearer sk_…` | — | `200` |
| `GET /healthz`, `GET /readyz` | Liveness / readiness (readiness = PostgreSQL reachable + queue below the high-water mark) | none | — | `200` / `503` |

### 1.2 Limits

| Limit | Value | Response | Phase 1 |
| --- | --- | --- | --- |
| Body (compressed) | 256 KB | `413` | SEC-06 |
| Body (decompressed) | 1 MB, enforced while streaming | `413` | SEC-06 |
| Events per batch | 500 | `413` (`too_many_events`) | NFR-ING-03 |
| Single event (serialized) | 16 KB | event rejected (`event_too_large`) | NFR-ING-03 |
| Request read timeout | 10 s | `408` | NFR-ING-05 |
| Rate (per key) | Token bucket; default 200 req/s, burst 400 (configurable per plan) | `429` + `Retry-After` | NFR-ING-04 |
| Rate (per IP, browser keys) | 20 req/s, burst 60 | `429` + `Retry-After` | SEC-06 |
| Quota (per project per day) | From `project_settings` (default unlimited when self-hosted) | `429` + `Retry-After` (seconds until UTC midnight, capped at 3,600) | CAP-30 |
| Queue high-water mark | 80% of queue capacity, or spool usage above 90% | `503` + `Retry-After: 30` | CAP-28, NFR-REL-04 |

### 1.3 Responses

All errors use RFC 9457 `application/problem+json` with a stable `type` URI suffix:

| Status | `type` | When | SDK action |
| --- | --- | --- | --- |
| `202` | — | Batch processed; `{ accepted: n, rejected: [{ index, reason }] }` (≤ 50 rejection entries returned; all are counted) | Done |
| `400` | `invalid_envelope` | Malformed JSON, batch-level schema failure, unsupported `schema` major | Drop and count; no retry |
| `401` | `invalid_credentials` | Unknown, revoked or expired key; `sk_` scope missing | Drop; stop for the page |
| `403` | `origin_not_allowed` | Public key used from an origin not in the allowlist | Drop; stop for the page |
| `408` | `timeout` | Slow client | Retry (counts toward the limit) |
| `413` | `payload_too_large` / `too_many_events` | Limits | Split the batch once, then drop |
| `415` | `unsupported_media_type` | Unknown content type or encoding | Drop |
| `429` | `rate_limited` / `quota_exceeded` | Limits | Pause for `Retry-After` |
| `503` | `backpressure` / `unavailable` | Queue full, spool full, PostgreSQL unreachable and key not cached | Retry after `Retry-After` |

Rejection reasons for individual events (closed list, versioned with the schema): `schema_invalid`, `unknown_type`, `event_too_large`, `unknown_environment`, `unknown_application`, `timestamp_out_of_range` (> 24 h in the future or > 7 days in the past after skew correction), `duplicate` (only when detected synchronously), `attribute_limit`.

### 1.4 Authentication at ingest

| Credential | Accepted on | Checks |
| --- | --- | --- |
| `pk_live_…` / `pk_test_…` (public) | `/v1/ingest/events`, `/v1/sdk-config` | 1. Key exists and is not revoked. 2. `Origin` (or `Referer` for beacons without `Origin`) is in `allowed_origins`; `*` is allowed only for `pk_test`. 3. Per-IP and per-key rate limits |
| `sk_live_…` (secret, scoped) | All ingest endpoints according to scopes | 1. Hash match in constant time. 2. Scope. 3. Optional environment restriction (`environment_ids`). No Origin check (server-to-server) |
| `pat_…` | **Rejected at ingest** | Platform API tokens never authorize telemetry |

The key cache maps `prefix → {hash, type, org_id, project_id, scopes, origins, env restriction, settings version}` with a TTL of 60 s. It is invalidated through PostgreSQL `LISTEN key_changed / settings_changed`. Revocation therefore takes effect in under 1 s normally and in ≤ 60 s in the worst case.

### 1.5 CORS

- `/v1/ingest/events` and `/v1/sdk-config`: `Access-Control-Allow-Origin` echoes the request origin **only if** it is allowed for the key. The key is known only after the body is read, so preflight answers generically: `OPTIONS` → `Allow-Origin: *`, `Allow-Methods: POST, GET`, `Allow-Headers: content-type, content-encoding`, `Max-Age: 86400`.
- `Allow-Credentials` is never set. The real protection is the server-side origin check (SEC-02), not CORS.
- Browsers normally send no preflight anyway (`text/plain`, NFR-SDK-06).

### 1.6 Idempotency

- Every event carries a UUIDv7 `id`. Re-sending the same batch is safe: duplicates are removed by §5.
- There is no batch-level idempotency key. It would add state without adding safety beyond event ids.

## 2. Event lifecycle (where each step happens)

| # | Step | Where | Component | Notes |
| --- | --- | --- | --- | --- |
| 1 | Collect event | Browser | Collector | `EventDraft` |
| 2 | Privacy filtering | Browser | Masking engine (MASK-01…08), exclusions (PRV-13), `beforeEvent` processors | First scrub (PRV-17) |
| 3 | Local queue | Browser | Bounded queue (CAP-24) | Oldest non-errors dropped first |
| 4 | Sampling | Browser | Session sampler, `httpSuccess` sampler | Session decision happens before collection starts; per-event sampling happens before enqueue (the brief's order 3→4 is swapped so sampled-out events never use queue memory) |
| 5 | Batching | Browser | Batcher | 50 / 64 KB / 5 s / lifecycle |
| 6 | Transmit | Browser | Transport | Beacon or `fetch keepalive` |
| 7 | Authenticate | Ingest | Auth hook | §1.4 |
| 8 | Tenant/project permissions | Ingest | Key cache → `TenantContext`; environment restriction; quota | — |
| 9 | Payload validation (envelope) | Ingest | Ajv (compiled batch schema, per-type schemas deferred to processing) | Fast reject for broken batches |
| 10 | Accept / reject | Ingest | Partial acceptance | `202` |
| 11 | Forward | Ingest → processing | In-memory bounded queue | ack happens **after** enqueue (§3) |
| 12 | Normalize, enrich | Processing | Processor chain (§4) | Second scrub |
| 13 | Persist | Processing | `TelemetryWriter` → ClickHouse | Batched; spool on failure |
| 14 | Aggregate | ClickHouse | Materialized views | At insert time |
| 15 | Retrieve | Platform API | Query module | Aggregates first |

## 3. Reliability and delivery semantics

| Hop | Semantics | Rationale |
| --- | --- | --- |
| Browser → ingest | **At-most-once per attempt, bounded retries (≤ 2)**, effectively best effort. A tab kill or offline period can lose events | Browser lifecycle; no persistent storage by design (CAP-24, PRV-05). Target ≥ 98% delivery under normal conditions (NFR-REL-02) |
| Server SDK → ingest | At-least-once within the SDK queue limits (retries ≤ 3); best effort on process exit beyond the flush timeout | NFR-SRV-02/03 |
| Ingest → processing (v1, no broker) | Accepted events live in memory until written. **A crash loses at most the in-memory queue**: the flush interval is 1 s, so normally ≤ about 2 s of accepted events per instance. Graceful SIGTERM drains up to 10 s | ADR-0007; acceptable for RUM data; a broker removes the gap at stage S3 |
| Processing → ClickHouse | At-least-once: retry ×3 within 5 s, then spool to disk and replay. Duplicates from replays are removed by §5 | NFR-REL-04 |
| End to end | **Not exactly-once.** Counts are exact after dedup in raw tables; aggregates may include rare duplicates (§5) | Exactly-once is not claimed |

| Mechanism | Design |
| --- | --- |
| Retry limits | SDK 2 (browser) / 3 (server); writer 3; spool replay unlimited with backoff (max 5 min interval) |
| Backoff | Exponential, base 1 s, factor 2, ±30% jitter; `Retry-After` overrides |
| Dead-letter | (a) Rejected events: not stored; counted by reason per project; a scrubbed **rejection sample** (first 100 per project per day) is kept 7 days in the blob store for debugging. (b) Poison write batches (ClickHouse rejects after 3 attempts with a non-retryable error): split in halves down to a single row; failing rows go to `deadletter/<date>/<table>.ndjson` (7 days) and increment `obs_deadletter_rows_total`, which raises a platform alert (deployment doc §4) |
| Partial batch acceptance | Yes, per event (CAP-29) |
| Ordering | None guaranteed. All queries order by `ts`. Session and page-view ids give logical grouping |
| Backpressure | Queue high-water mark → `503`; spool above 90% → `503`; per-tenant quota → `429` (CAP-28) |
| Spool | Local append-only NDJSON segments per table (`/var/lib/obs/spool`), max size configurable (default 2 GB ≈ 80 min at the medium design EPS × 450 B). Replayed in order; segments deleted after a successful insert |

## 4. Processing architecture

The processor chain runs per batch inside the `ingest` process (v1) on a worker loop that drains the queue. There are **no per-event async calls** except cached lookups.

```ts
interface Processor {
  name: string;
  appliesTo: "*" | readonly EventType[];
  /** Pure apart from ctx lookups; return null to drop (with ctx.reject(reason)). */
  process(event: WorkingEvent, ctx: ProcessContext): WorkingEvent | null;
}
interface ProcessContext {
  tenant: TenantContext;            // org, project, settings snapshot
  reject(reason: RejectReason): void;
  lookups: { geo(ip): Country; ua(ua): UaInfo; env(slug): EnvId | null; app(slug): AppId | null };
  metrics: ProcessorMetrics;
}
```

| Order | Processor | Responsibility | Requirements |
| --- | --- | --- | --- |
| 1 | `upgrade` | Apply the schema upgrader for older majors | NFR-MNT-03 |
| 2 | `validate` | Per-type Ajv validator (`removeAdditional`) | EXT-02 |
| 3 | `resolve` | `application_id`, `environment_id` (auto-create policy); reject unknown | §1.3 reasons |
| 4 | `normalize` | Clock skew, timestamp range, units, route templating for missing routes (MASK-06 style), cardinality guard (`"(other)"`) | CAP-R2, CAP-R7 |
| 5 | `scrub` | MASK-01…08 with project rules; query removal on every URL field | PRV-17 |
| 6 | `enrich` | UA → browser/OS/device; IP → country (IP dropped afterwards); `sdk`, `release` | PRV-03/04 |
| 7 | `dedup` | `event_id` in a per-instance LRU (10 min window, max 1 M ids, about 60 MB) | CAP-26 |
| 8 | `sample` | Server-side sampling for configured types (covers old SDKs); quota accounting | CAP-22/30 |
| 9 | `fingerprint` | Error fingerprint (data §6.4) | F-ERR-09 |
| 10 | `symbolicate` (async, optional) | When source maps exist: resolve frames into `stack_symbolicated`, with a cache; if it is not ready within 200 ms, the event is written unsymbolicated and a worker backfills | F-ERR-08, NFR-ING-08 |
| 11 | `route` | Map `type` → table + column projection | Data §2 |
| 12 | `write` | Group per table; flush at ≥ 1,000 rows or 1 s | CAP-R1 |

**Adding a processor:**

1. Implement `Processor`.
2. Register it with `chain.register(p, { after: "scrub" })`.
3. Add unit tests with fixture events.

Ordering constraints are validated at startup: `scrub` must run before `write`, `resolve` before anything tenant-specific.

## 5. Deduplication strategy

| Layer | Catches | Limit |
| --- | --- | --- |
| SDK | Never re-generates ids on retry (the same serialized batch is resent) | — |
| Ingest LRU (per instance, 10 min) | Retries that reach the same instance (all retries in single-instance deployments) | Retries routed to another instance in multi-instance setups |
| ClickHouse `ReplacingMergeTree` | All duplicates in **raw** tables, after background merges | Before merge, raw queries can see duplicates unless `FINAL` is used (only for small drill-down queries) |
| Aggregates | Only what the LRU caught; MVs see every inserted row | Cross-instance duplicates are counted twice |

**Accuracy statement:**

- Single-instance deployments meet NFR-ING-06 (≥ 99.9% within 24 h).
- Multi-instance deployments can over-count aggregates by the cross-instance retry rate. That rate is expected to be < 0.1% (retries are rare and only some cross instances), but it is **unmeasured**.
- OD-04 decides whether to add shared dedup (e.g. a small dedup table or Valkey with a TTL) if the measured rate exceeds 0.1%.

## 6. Queue and buffering evaluation

| Option | Initial complexity | Throughput | Durability | Operating cost | Failure recovery | Horizontal scaling |
| --- | --- | --- | --- | --- | --- | --- |
| **In-process queue + disk spool** | **Lowest** | High (no hop) | Memory until written (≤ about 2 s); spool for store outages | None | Spool replay; crash loses the queue | Per instance, stateless |
| PostgreSQL-backed queue (`SKIP LOCKED` table) | Low | Moderate: every event is written twice, and PostgreSQL becomes the bottleneck long before ClickHouse | Durable | Adds write load and vacuum on the config database | Good | Limited |
| Redis/Valkey Streams | Medium | High | Configurable (AOF); memory-bound | Extra service | Consumer groups | Good |
| Dedicated broker (Redpanda/Kafka, NATS JetStream) | High | Very high | Durable, replicated | Highest | Replay | Excellent |

**Recommendation for v1 (ADR-0007):** an in-process queue with a disk spool.

- PostgreSQL as a queue is rejected because it puts the telemetry write load on the configuration database.
- Introduce a broker at the CAP-40 trigger. The `ProcessorChain` interface stays the same and only the transport between ingest and processing changes.

## 7. Query and aggregation architecture

### 7.1 Source selection

| Query | Range ≤ 6 h | 6 h – 7 d | > 7 d |
| --- | --- | --- | --- |
| Time series (vitals, API, errors, page views) | `*_1m` | `*_1m` | `*_1h` |
| Breakdowns (route, release, device) | `*_1m` | `*_1m` | `*_1h` |
| Breakdowns (browser, OS, country) | `vitals_dims_1h` | `vitals_dims_1h` | `vitals_dims_1h` |
| Issue list | `errors_1m` / `errors_1h` + PostgreSQL `issues` | same | same |
| Drill-down lists (recent errors, slow requests, single session) | raw with tight filters + `LIMIT` | raw (if retained) | not available beyond raw retention; the UI says so |
| Trace by id | `spans` (bloom/sort key on `trace_id`) | same | until span retention |

### 7.2 Techniques

| Technique | Design |
| --- | --- |
| Percentiles | `quantilesTDigestWeightedMerge(0.5, 0.75, 0.95)`. Approximate (t-digest, typically ≤ 1% relative error at p75; to be confirmed in SPK-01). The UI labels values as approximate |
| Time windows | Buckets aligned to UTC minute or hour; the client's time zone is applied for display only; `now`-relative ranges are rounded to the bucket so caching works |
| Error grouping | Fingerprint (data §6.4); issue list = PostgreSQL `issues` (status) joined in the app with `errors_*` counts for the range |
| API latency distribution | Percentiles per `(host, path_template, method, graphql_operation)` + histogram buckets (`countIf` in fixed ms buckets: 50, 100, 200, 500, 1 k, 2 k, 5 k, 10 k) |
| Filtering | Only on aggregate keys for aggregated views; other filters force the raw source with a range cap |
| Pagination | Keyset (`ts, event_id`) for raw lists; offset only for top-N tables ≤ 1,000 groups (NFR-DSH-03) |
| Caching | In-process LRU, key `hash(scope, query)`, TTL 60 s, max 200 MB; no cache for drill-downs |
| Guards | `max_execution_time = 15`, `max_result_rows`, `max_memory_usage` per query; the API returns `422 range_too_large` instead of running an unbounded scan |

## 8. Data persistence workflow

```mermaid
sequenceDiagram
  participant P as Processor chain
  participant W as Batch writer
  participant CH as ClickHouse
  participant S as Spool
  P->>W: rows grouped by table
  loop every 1 s or ≥1000 rows per table
    W->>CH: INSERT … FORMAT JSONEachRow (async_insert=0, insert_deduplicate=1)
    alt success
      CH-->>W: ok (MVs update aggregates)
    else retryable error (×3, ≤5 s)
      W->>CH: retry
    else still failing
      W->>S: append segment
    end
  end
  loop every 30 s while spool not empty
    S->>W: oldest segment
    W->>CH: INSERT
    W->>S: delete segment on success
  end
```

The writer batches itself, so ClickHouse `async_insert` is off. Block-level insert deduplication catches a retried *identical* block. It is on by default for replicated tables only; non-replicated single-node tables need the MergeTree setting `non_replicated_deduplication_window` (proposed: 1000), to be confirmed in SPK-01. Together with the ingest LRU, it complements `ReplacingMergeTree`.

## 9. Operational considerations

| Concern | Design |
| --- | --- |
| Metrics (OpenMetrics `/metrics` on each role) | `obs_ingest_requests_total{status}`, `obs_ingest_events_total{result, reason}`, `obs_ingest_latency_seconds`, `obs_queue_depth`, `obs_queue_oldest_seconds`, `obs_write_rows_total{table}`, `obs_write_latency_seconds`, `obs_spool_bytes`, `obs_deadletter_rows_total`, `obs_dedup_hits_total`, `obs_key_cache_hit_ratio` |
| Logs | JSON lines (pino); request id; never log payload bodies or keys (prefix only) |
| Graceful shutdown | Stop accepting (`readyz` → 503), drain the queue ≤ 10 s, flush the writer, close pools |
| Capacity check | Spike SPK-03: k6 at the medium design EPS (609) on TE-3, the target from NFR-ING-02 |
| Configuration | `OBS_INGEST_QUEUE_MAX_EVENTS` (default 20,000), `OBS_INGEST_FLUSH_MS` (1,000), `OBS_SPOOL_DIR`, `OBS_SPOOL_MAX_BYTES`, `OBS_DEDUP_LRU_SIZE` |
