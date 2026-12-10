# PH2-06 – Deployment, Infrastructure and Technical Design Validation

| Field | Value |
| --- | --- |
| Work item | PH2-06 |
| Status | Proposed |
| Phase 1 inputs | P3, P4, P13 (principles), NFR-*, CAP-*, T9, ADR-0001 |

## 1. Local development architecture

**Goal:** a laptop with Docker and Node 22 runs the whole product, with no cloud account and no paid service.

| Service | How it runs locally | Why |
| --- | --- | --- |
| PostgreSQL 16 | Docker Compose | Config store |
| ClickHouse (LTS) | Docker Compose | Telemetry store |
| Platform (`role=all`) | On the host: `npm run dev` (tsx watch). Optional Compose profile `full` runs the built image instead | Fast reload; one process covers ingest, api and worker |
| Dashboard | Vite dev server; proxies `/api` and `/auth` to the platform | Hot module reload; same-origin in dev |
| Blob store | Local directory (`./.data/blobs`) through the `BlobStore` disk adapter | No MinIO needed until S3-specific behaviour is tested (optional profile `s3`) |
| Redis / broker | **None** | Not part of v1 (ADR-0001, ADR-0007) |
| Mail | None until the alerting phase (then Mailpit in a profile) | — |

Illustrative `docker-compose.yml` (a configuration example; Phase 3 creates the real file):

```yaml
services:
  postgres:
    image: postgres:16
    environment: { POSTGRES_DB: obs, POSTGRES_USER: obs, POSTGRES_PASSWORD: obs-local-only }
    ports: ["5432:5432"]
    volumes: [pg:/var/lib/postgresql/data]
    healthcheck: { test: ["CMD", "pg_isready", "-U", "obs"], interval: 5s }
  clickhouse:
    image: clickhouse/clickhouse-server:${CLICKHOUSE_VERSION}   # pinned LTS tag, set in .env
    environment: { CLICKHOUSE_DB: obs, CLICKHOUSE_USER: obs, CLICKHOUSE_PASSWORD: obs-local-only }
    ports: ["8123:8123"]
    ulimits: { nofile: { soft: 262144, hard: 262144 } }
    volumes: [ch:/var/lib/clickhouse]
  platform:
    profiles: ["full"]
    build: .
    command: ["node", "dist/server.js", "--role=all"]
    env_file: .env
    ports: ["4000:4000"]
    depends_on: { postgres: { condition: service_healthy }, clickhouse: { condition: service_started } }
volumes: { pg: {}, ch: {} }
```

The local passwords are throwaway values for a localhost-only setup. Real deployments read secrets from the secret store (§3).

**Developer flow** (Phase 3 scripts):

1. `docker compose up -d`
2. `npm run db:migrate` (both stores)
3. `npm run seed:dev` (creates a dev org, project, `pk_test` key and dev user)
4. `npm run dev`
5. Open the example app, which sends telemetry to the local ingest.

## 2. Docker strategy and deployment models

One image, `obs-platform:<version>`:

- multi-stage build on `node:22-slim`;
- runs as a non-root user with a read-only root filesystem (except `/var/lib/obs` for the spool);
- contains the built dashboard static files;
- the role is selected by `--role` or `OBS_ROLES`;
- migrations run through `obs-platform migrate` as a one-off job, never automatically at startup in production.

| Model | Topology | What changes from the previous model | Status |
| --- | --- | --- | --- |
| M1 Local development | §1 | — | Phase 3 |
| M2 Single-server self-hosted | One VM: Compose with `platform(role=all)`, PostgreSQL, ClickHouse, **Caddy** (automatic TLS); nightly backups to disk/S3; external uptime probe | TLS proxy, backups, real secrets. Fits the small/medium capacity scenarios (CAP §3) | First deployable target |
| M3 Containerized production | Separate containers per role (`ingest` ×N, `api` ×2, `worker` ×1 + standby), managed or self-run PostgreSQL with a replica, ClickHouse single node or replicated (Keeper), S3-compatible blobs, load balancer | Role split (S1/S2); HA profile for NFR-ING-01 99.9% | Large customers |
| M4 Managed SaaS | M3 per region + multi-org self-service, quotas, billing, region label; orchestration (Kubernetes or a managed container service) chosen then | Additive features only (F-TEN-07); no architecture change | Depends on OQ-03 |
| M5 Large distributed | M3 + broker (Redpanda/NATS) + `processor` role + sharded ClickHouse cluster | CAP-40 trigger | Only when measured |

The local architecture does not block cloud deployment, for three reasons:

1. the same image and configuration convention are used everywhere;
2. storage sits behind adapters (S3 API, standard PostgreSQL and ClickHouse protocols);
3. there are no host-specific assumptions, since the spool path is configurable.

## 3. Environment management

| Environment | Purpose | Data | Auth | Notes |
| --- | --- | --- | --- | --- |
| local | Development | Seed + synthetic | Dev user shortcut allowed (localhost only) | Compose |
| development | Shared integration of main-branch builds | Synthetic | OIDC test IdP or local accounts | Auto-deploy from `main` |
| qa | Test cycles, contract and E2E suites | Synthetic + recorded fixtures | Local accounts | Reset weekly |
| staging | Release candidates; pilot staging sends real staging telemetry | Pilot staging data (no production personal data) | OIDC | Same topology as production at a smaller size |
| production | Customers | Real | OIDC / local | HA profile when required |

**Configuration conventions:**

- Every setting is an environment variable with the `OBS_` prefix.
- Every secret can also be given as `<NAME>_FILE` (a path to a mounted secret), which is preferred in production.
- Configuration is validated at startup with a schema, and the service **refuses to start** on invalid or unsafe combinations, e.g. the dev auth shortcut outside development or a missing `OBS_ENCRYPTION_KEY` in production.

| Variable | Example | Secret |
| --- | --- | --- |
| `OBS_ROLES` | `all` / `ingest` / `api,worker` | no |
| `OBS_PUBLIC_URL`, `OBS_INGEST_URL` | `https://app.example.com`, `https://ingest.example.com` | no |
| `OBS_PG_URL` | `postgres://obs@pg:5432/obs` (password via `OBS_PG_PASSWORD_FILE`) | yes (password) |
| `OBS_CH_URL`, `OBS_CH_WRITER_USER`, `OBS_CH_READER_USER` | — | yes (passwords) |
| `OBS_ENCRYPTION_KEY_FILE` | 32-byte key for application-level encryption | yes |
| `OBS_SESSION_SECRET_FILE` | CSRF token HMAC | yes |
| `OBS_OIDC_*` | Instance-default IdP (per-organization connections live in the database) | client secret yes |
| `OBS_BLOB_DRIVER`, `OBS_BLOB_PATH` / `OBS_S3_*` | `disk` / `s3` | S3 keys yes |
| `OBS_SPOOL_DIR`, `OBS_SPOOL_MAX_BYTES` | `/var/lib/obs/spool`, `2147483648` | no |
| `OBS_AUTH_LOCAL`, `OBS_AUTH_DEV_USER` | `true`, `dev@example.local` (development only) | no |
| `OBS_LOG_LEVEL`, `OBS_METRICS_PORT` | `info`, `9464` | no |

**Rules:**

- `.env` files are gitignored; `.env.example` contains **placeholders only**.
- Secret scanning runs in CI (NFR-SEC-04). This applies directly to finding INV-F07, which is still open in this repository's working tree.

## 4. Observability of the platform

The platform must detect failures of its own pipeline **without relying on that pipeline**.

| Signal | Source | Collected by | Alert (examples) |
| --- | --- | --- | --- |
| API / ingest health | `/healthz`, `/readyz` | External blackbox probe (any uptime service or Prometheus blackbox exporter), every 30 s | 2 consecutive failures |
| Ingestion throughput and failures | `obs_ingest_requests_total`, `obs_ingest_events_total{result,reason}` | Prometheus-compatible scraper of `/metrics` | 5xx rate > 1% for 5 min; rejected share > 20% for a project (misconfigured SDK) |
| Queue depth / age | `obs_queue_depth`, `obs_queue_oldest_seconds` | Same | Oldest > 10 s for 5 min |
| Processing / write latency | `obs_write_latency_seconds`, `obs_spool_bytes`, `obs_deadletter_rows_total` | Same | Spool > 0 for 10 min; any dead-letter rows |
| End-to-end freshness | **Canary:** each ingest instance sends a synthetic event to the internal project `_platform` every 60 s; the worker queries it and exports `obs_pipeline_freshness_seconds` | Same | Freshness > 120 s (NFR-ING-07 budget is 30 s p95) |
| Database performance | PostgreSQL exporter (connections, slow queries); ClickHouse `system.metrics` and `system.parts` (parts per partition, merges, disk) | Same | Parts per partition > 300; disk > 80% |
| Storage utilisation | Volume usage, ClickHouse table sizes per tenant | Same + daily usage job | Projected full in < 14 days |
| Dashboard API latency | `obs_api_request_duration_seconds{route}` | Same | p95 > 3 s for 15 min (NFR-DSH-01) |
| SDK health | `sdk_health` events per `sdk_version` (drop reasons, unsupported collectors) | The product itself (this signal is about SDKs, not the pipeline) | Shown on the project overview |

- Logs are JSON to stdout, collected by the host platform.
- Platform tracing (OpenTelemetry Node SDK exporting to an operator-chosen backend) is optional and off by default.
- The operator's Prometheus + Alertmanager (or equivalent) is **external** to the product. A reference rules file is a Phase 3 deliverable.

## 5. CI/CD design (expectations; no pipeline is built in Phase 2)

| Stage | Checks | Blocks merge? |
| --- | --- | --- |
| Static | `tsc --build` (project references), ESLint, Prettier, dependency rules (NFR-MNT-06), forbidden APIs (e.g. `dangerouslySetInnerHTML` in the dashboard) | Yes |
| Unit | Vitest for all packages; coverage thresholds (NFR-MNT-05) | Yes |
| Contracts | JSON Schemas compile; examples validate; OpenAPI lint (Spectral) and breaking-change diff against `main` (oasdiff); SDK emits only schema-valid events | Yes |
| Integration | Testcontainers: PostgreSQL + ClickHouse; migrations up from empty **and** from the previous release; ingest → ClickHouse round trip; cross-tenant suite (NFR-SEC-03) | Yes |
| SDK browser | Playwright in Chromium, Firefox and WebKit; size-limit; performance-overhead job (nightly, plus on PRs touching the SDK) | Yes (size, functional); perf regression > 10% blocks |
| Security | `npm audit` / OSV scanner, secret scanning (gitleaks), container image scan (Trivy), SBOM (CycloneDX) | Critical/high: yes |
| Build | Docker image build (multi-arch), dashboard build, SDK packages packed (`npm pack --dry-run`, exports map check) | Yes |
| Release | Changesets → versions and changelogs; signed tags; images tagged `x.y.z`; npm publish with provenance | Manual approval |
| Migrations | Migration lint (no destructive statements in a minor release), dry run against a staging snapshot | Yes for release |

## 6. Testing strategy

| Test type | Scope | Tooling | Environment | Phase 1 link |
| --- | --- | --- | --- | --- |
| SDK unit | Core pipeline, collectors with fake entries, masking corpus, consent state machine, sampler | Vitest (+ happy-dom) | CI | NFR-SDK-07/10, MASK acceptance |
| Browser integration | Fixture pages: vitals accuracy, fetch/XHR transparency, lifecycle/bfcache, no preflights, consent | Playwright (3 engines) + a local ingest stub that records batches | CI | NFR-SDK-06/08/09 |
| Event schema validation | Every example and every SDK-emitted fixture against the JSON Schema; upgrader tests per supported major | Ajv | CI | NFR-MNT-03 |
| Ingestion API | Auth (pk/sk/pat), origin checks, limits, partial acceptance, error formats, `Retry-After` | Vitest + Fastify `inject`; contract tests generated from OpenAPI | CI | NFR-ING-03/04 |
| Multi-tenant authorization | Two organizations × two projects × four roles; every endpoint is tried with every principal; expect 200/403/404 exactly per the permission table; ClickHouse queries checked for the scope | Table-driven tests | CI | NFR-SEC-03 |
| Database integration | Migrations, TTL behaviour (accelerated with small values), materialized views, dedup (ReplacingMergeTree + `OPTIMIZE FINAL` in the test), deletion workflows | Testcontainers | CI | PRV-30…38, CAP-26 |
| Load | k6: ingest at the medium design EPS (609) for 30 min, burst ×3, spool behaviour with ClickHouse paused; dashboard queries on TE-4 | k6 + synthetic generator (from `capacity-model.mjs` distributions) | TE-3 | NFR-ING-02, NFR-DSH-01/05 |
| Security | ZAP baseline on the dashboard/API, XSS corpus through telemetry, auth flows, ReDoS rules, dependency scans | OWASP ZAP, custom corpus | Staging | SEC-20/22 |
| End to end | Example app (Next.js + vanilla) → ingest → dashboard shows the expected values | Playwright | CI nightly / staging | F-DSH |

**SDK overhead measurement** (NFR-SDK-01/02/04/05):

1. **Pages:** the 3 reference pages from TE-1, each built twice, with and without the SDK (same build otherwise).
2. **Lab settings:** Chrome via Playwright + CDP, 4× CPU slowdown, Lighthouse mobile network throttling, 10 runs per variant, median.
3. **Main-thread time:** collected from a CDP trace by attributing `EvaluateScript`, `FunctionCall` and `TimerFire` slices to the SDK bundle URL. Init cost is measured up to the first idle; ongoing cost is per 10 events (synthetic fetch bursts).
4. **Long tasks:** long tasks (> 50 ms) with SDK frames are counted; the target is 0.
5. **Memory:** heap snapshot after 30 min of scripted SPA navigation, with the SDK's retained size compared against the variant without it.
6. **Network:** request count and bytes per page view from the network log.
7. **Bundle size:** `size-limit` per entry point.
8. **Output:** a JSON report stored per commit; a > 10% regression fails the job.

## 7. Architecture validation against Phase 1

| Area | Phase 1 requirement | Design response | Verdict |
| --- | --- | --- | --- |
| Feature coverage | F-RUM, F-ERR, F-API, F-TRC, F-CEV, F-DSH, F-ALR, F-TEN, F-SDK, F-DAT, F-INT | Every feature has a component, contract and test ([traceability matrix](requirements-traceability-matrix.md)) | Covered. Alerting is contract-only (by design; alerting phase) |
| SDK size | NFR-SDK-01 (12/15 KB) | Package split, tree-shaking, `web-vitals` the only dependency, no Ajv in the browser | Plausible (prototype 7.2 KB); verify in SPK-02 |
| Main thread | NFR-SDK-02 | Idle-time init, passive observers, no sync serialization in hot paths | Plausible; verify in SPK-02 |
| No preflight | NFR-SDK-06 | `text/plain`; compression same-origin only | Met by design |
| Ingest throughput | NFR-ING-02 (609 EPS single node) | In-process pipeline, batched writes | Plausible; verify in SPK-03 |
| Availability | NFR-ING-01 | M2 99.5% / M3 99.9% | Met by design (needs operations) |
| Dedup | NFR-ING-06 | LRU + ReplacingMergeTree | **Met for single instance; open for multi-instance (OD-04)** |
| Ingest → query latency | NFR-ING-07 (30 s) | 1 s flush + MV at insert | Met by design; the canary measures it |
| Dashboard latency | NFR-DSH-01 | Aggregates, source routing, guards, cache | Plausible; verify in SPK-01 |
| Alert latency | NFR-ALR-01 | 1m aggregates + 60 s evaluation (alerting phase) | Feasible |
| Reliability | NFR-REL-01…06 | SDK isolation, counted drops, spool, backups | Met by design, except the crash window (AR-01, documented) |
| Privacy | PRV-01…40, MASK-* | Double scrubbing, schema limits, server-only tenant fields, deletion and export workflows | Covered; legal items still open (OQ-08/09) |
| Capacity | CAP-01…42 | Scaling stages S0–S5 with triggers | Covered for the hypothetical scenarios; real data still missing (OQ-05) |
| Tenant isolation | ADR-0003, SEC-11/13/14 | Credential-derived tenant, scoped builders, 404 policy, tests | Covered; RLS/row policies open (OD-06/07) |
| Extensibility | EXT-01…07 | Integrations, processors, storage adapters, permission map, schema minor path | Covered |
| Deployment flexibility | P3/P4 | One image, M1–M5 | Covered |
| Operational complexity | P13 | 3 runtime dependencies (PostgreSQL, ClickHouse, optional S3); no broker/Redis/K8s | Acceptable; ClickHouse skills risk AR-02 |

### 7.1 Validation spikes (first work in Phase 3)

| ID | Spike | Validates | Exit criterion |
| --- | --- | --- | --- |
| SPK-01 | ClickHouse schema with 50 M synthetic events (TE-4) | CAP-V2/V3, NFR-DSH-01, t-digest accuracy, codecs, `non_replicated_deduplication_window` | p95 targets met; stored size and accuracy recorded; ADR-0002 → Accepted or revised |
| SPK-02 | SDK skeleton (core + vitals + http + transport + consent) on the reference pages | NFR-SDK-01/02/06, browser matrix (G2 from Phase 1) | Budgets met |
| SPK-03 | Ingest pipeline load test (in-process queue, writer, spool) | NFR-ING-02/07, NFR-REL-04 | 609 EPS p95 < 100 ms; spool replay works |
| SPK-04 | Next.js integration on the pilot (App Router route templates via `useParams`, `instrumentation.ts`, proxy, Amplify env pass-through) | NFR-CMP-04, INV-F01 | Templates correct for every dynamic route in the pilot |
| SPK-05 | OpenTelemetry web SDK size measurement | ADR-0004 rationale (Phase 1 G4) | Size recorded |

## 8. Operational risks

| ID | Risk | Likelihood | Impact | Mitigation |
| --- | --- | --- | --- | --- |
| OR-01 | ClickHouse "too many parts" under small inserts | Medium | High | Writer batching ≥ 1,000 rows / 1 s; monitoring of parts; SPK-03 |
| OR-02 | Disk fills (spool or ClickHouse) | Medium | High | Spool cap + backpressure; disk alerts; retention enforcement |
| OR-03 | Single-node failure (M2) | Medium | Medium | Documented RPO/RTO; backups; external probe; M3 for HA |
| OR-04 | Migrations break ingest during upgrades | Low | High | Additive migrations; migrate-then-deploy; compatibility tests from the previous release |
| OR-05 | Key cache serves a revoked key for ≤ 60 s | Low | Low | `LISTEN/NOTIFY` invalidation; documented |
| OR-06 | Operators lack ClickHouse experience | Medium | Medium | Runbooks; managed ClickHouse as an option behind the same adapter |
