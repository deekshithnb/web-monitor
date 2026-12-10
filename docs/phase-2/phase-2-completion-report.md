# Phase 2 Completion Report

| Field | Value |
| --- | --- |
| Phase | 2: Architecture and Technical Design |
| Date | 2026-12-10 |
| **Status** | **Complete as a design. Not accepted.** All six work items and every required artifact exist, and the cross-checks pass. Two conditions remain: (1) Phase 1 and Phase 2 decisions are all *Proposed* and need sign-off; (2) five validation spikes must confirm performance-sensitive choices before their ADRs can be Accepted. Nothing is blocked. |

## 1. Work items completed

| ID | Work item | Deliverable | Status |
| --- | --- | --- | --- |
| PH2-01 | System architecture | [system-architecture.md](system-architecture.md) | Done: 11 components, boundaries and protocols, style comparison, 9 diagrams, scaling stages S0–S5 |
| PH2-02 | SDK and integrations | [sdk-architecture.md](sdk-architecture.md), [sdk-public-api.d.ts](contracts/typescript/sdk-public-api.d.ts) | Done: 6 packages now, 2 later; 10 collectors; plugin model; Next.js App Router contract |
| PH2-03 | Event schema and data | [data-architecture-and-event-schemas.md](data-architecture-and-event-schemas.md), [telemetry-batch.v1.schema.json](contracts/schemas/telemetry-batch.v1.schema.json) | Done: 11 event types, versioning rules, 21 PostgreSQL tables, 9 ClickHouse tables + aggregates, lifecycle |
| PH2-04 | Ingestion and processing | [ingestion-and-processing-architecture.md](ingestion-and-processing-architecture.md), [ingest-api.v1.yaml](contracts/openapi/ingest-api.v1.yaml) | Done: 7 operations, delivery semantics, 12 processors, dedup accuracy statement, queue evaluation |
| PH2-05 | API, auth, tenancy | [api-and-multi-tenant-architecture.md](api-and-multi-tenant-architecture.md), [platform-api.v1.yaml](contracts/openapi/platform-api.v1.yaml) | Done: full endpoint catalogue, conventions, 3 credential types, RBAC table, STRIDE model with 14 threats |
| PH2-06 | Deployment and validation | [deployment-and-validation-strategy.md](deployment-and-validation-strategy.md) | Done: local stack, models M1–M5, environment conventions, self-monitoring, CI/CD, test strategy, validation, spikes |

## 2. Documents created or updated

- **Created** in `docs/phase-2/`:
  - README;
  - the 6 architecture documents;
  - assumptions and open decisions;
  - traceability matrix;
  - this report;
  - `contracts/` (1 JSON Schema, 2 examples, 2 OpenAPI files, 1 `.d.ts`);
  - `tools/validate-contracts.mjs`.
- **Created** in `docs/architecture/decisions/`: ADR-0005…0009.
- **Updated:**
  - ADR-0001 got a dated "Amendment (Phase 2)" section; the decision itself is unchanged;
  - the decisions README now maps the brief's ADR names to the existing numbering.
- **Phase 1 documents were not modified.**

## 3. Final architecture overview

The system is a **modular monolith** shipped as one Docker image, run as `ingest`, `api` and `worker` roles:

- it stores configuration in **PostgreSQL** and telemetry in **ClickHouse**;
- it receives data from a **framework-agnostic browser SDK** (`@obs/core` + `@obs/browser`), optional integrations (React, Next.js now; Vue, Angular later), a **Node SDK**, and **OTLP**;
- the **dashboard** is a React SPA using only the public Platform API.

Ingest validates, authenticates by key and enqueues. An in-process processor chain normalizes, scrubs, enriches, deduplicates and writes batches. ClickHouse materialized views maintain 1-minute and 1-hour aggregates. Dashboards read aggregates and use raw data only for drill-downs.

## 4. Technology recommendations (all Proposed)

| Area | Choice |
| --- | --- |
| Language / runtime | TypeScript, Node.js 22 LTS |
| HTTP | Fastify 5 |
| Validation | JSON Schema 2020-12 + Ajv |
| Stores | PostgreSQL 16+, ClickHouse LTS |
| Blobs | Disk / S3 API |
| Dashboard | React 19 + Vite + ECharts |
| Auth | OIDC (`openid-client`), Argon2id local accounts, server sessions |
| Packaging | Docker image + Compose; Caddy for TLS on a single server |
| Repo | npm workspaces |

Not introduced: Redis, a message broker, Kubernetes, paid cloud services.

## 5. Architecture decisions

| ADR | Topic |
| --- | --- |
| ADR-0001 (amended) | Architecture style |
| ADR-0002 | Storage split |
| ADR-0003 | Tenant isolation |
| ADR-0004 | Tracing standards |
| ADR-0005 | SDK packaging |
| ADR-0006 | Event schema |
| ADR-0007 | Ingestion model |
| ADR-0008 | Authentication |
| ADR-0009 | Deployment |

All are **Proposed**. The decision log is D2-01…D2-14 in [assumptions-and-open-decisions.md](assumptions-and-open-decisions.md).

## 6. SDK design summary

- **Plugin model:** one `Integration` interface covers collectors, framework adapters and processors.
- **Init:**
  - idempotent; never throws;
  - an invalid config returns a no-op client;
  - refuses `sk_` keys;
  - collectors are set up at idle time.
- **Consent:** an adapter with a state machine (pending, granted, denied, disabled).
- **Transport:** `text/plain` beacons, so there is no preflight. Compression is used only same-origin, which resolves Phase 1 contradiction P1R-03.
- **Limits:** bounded queue, error-loop guard, retry ×2 with backoff.
- **Next.js:** route templates come from `usePathname` + `useParams`; the server entry is separate and guarded with `server-only`.
- **Budgets:** core 12 KB, all collectors 15 KB gzip (the prototype is 7.2 KB).

## 7. Event and storage design summary

- **Wire format:** batches with shared `sdk` and `resource` blocks, events with a small envelope and typed `data`.
- **Types:** 11 event types, versioned `MAJOR.MINOR`. Unknown properties are stripped; unknown types are rejected per event.
- **Server-only fields:** tenant fields are added by the server only.
- **ClickHouse:**
  - typed tables with tenant-led sort keys;
  - `ReplacingMergeTree` for dedup;
  - per-row TTL for per-project retention;
  - weighted t-digest aggregates, so sampled data is re-weighted.
- **Issues:** fingerprints in ClickHouse, workflow in PostgreSQL via a worker roll-up.
- **Lifecycle:** deletion, export and backup designs are documented.

## 8. Ingestion design summary

- **Endpoints:** events, OTLP traces, SDK config, source maps, limits, health.
- **Protection:** size, rate, quota and backpressure limits with RFC 9457 errors.
- **Partial acceptance:** `202` with the list of rejected events.
- **Delivery:**
  - browser delivery is best effort;
  - processing to storage is at-least-once (spool);
  - end to end is **not** exactly-once;
  - a process crash can lose ≤ about 2 s of queued events (documented).
- **Dedup:** exact in single-instance deployments; multi-instance accuracy is open (OD-04).

## 9. API and security design summary

- **Two hosts:** `ingest.*` for SDKs and `app.*` for the dashboard and Platform API.
- **Platform API:**
  - `/api/v1`, nested by organization and project;
  - cursor pagination, ETag / `If-Match`, `Idempotency-Key`;
  - problem+json errors;
  - `404` for resources outside the caller's scope.
- **Users:** OIDC + local accounts, server sessions, CSRF token + `SameSite`, PATs.
- **Machines:** separate keys: `pk_` (public, origin-checked) and `sk_` (scoped secret).
- **RBAC:** Owner, Admin, Developer, Viewer, with a permission map and project-level narrowing.
- **Tenancy:** tenant only from the credential; scoped query builder.
- **Threats:** a STRIDE model with 14 threats and their mitigations.

## 10. Deployment strategy

| Model | Description |
| --- | --- |
| M1 | Local Compose (PostgreSQL + ClickHouse; platform and dashboard on the host) |
| M2 | Single server with Caddy and backups (first deployable target) |
| M3 | Role-split containers with HA |
| M4 | SaaS |
| M5 | Broker + ClickHouse cluster, on measured triggers |

- Self-monitoring uses external probes, OpenMetrics and a canary event, and does not depend on the product's own pipeline.

## 11. Important architectural risks

| ID | Risk |
| --- | --- |
| AR-01 | Crash window in the in-process queue |
| AR-02 / OR-06 | ClickHouse operations skills |
| AR-04 / P1R-06 | Dedup across instances |
| OR-01 | Too many ClickHouse parts |
| OR-02 | Disk filling |
| TH-01 | Telemetry spoofing with public keys (inherent to RUM) |
| TH-14 | Weak pseudonymisation if hashed user ids are enabled |
| AR-05 | Nothing is signed off yet |
| AR-06 | Capacity is still hypothetical |

## 12. Open decisions

OD-01…OD-12 ([list](assumptions-and-open-decisions.md#4-open-architectural-decisions)). The ones that affect early Phase 3 work:

- **OD-06:** PostgreSQL RLS in v1 (the default is to enable it on key tables).
- **OD-08:** how the pilot moves from the prototype (the default is re-integration).
- **OD-01/02/03:** name, licence, SaaS. These are business decisions.

## 13. Phase 1 requirement coverage

[Traceability matrix](requirements-traceability-matrix.md):

- **Features:** every feature group is mapped to a component, design, contract, privacy/security rule, validation method and proposed implementation phase. F-RUM-10 and F-DSH-11 are deferred because of their Could priority.
- **NFRs:** every NFR has a design consideration and a validation method.
- **Phase 1 review:** found 11 items (P1R-01…11). Three contradictions or overlaps were resolved (P1R-03, P1R-04, P1R-05); the rest are recorded with owners.

### Validation performed

| Check | Result |
| --- | --- |
| `validate-contracts.mjs` | Both examples validate; 10 negative cases fail as expected; 120 OpenAPI `$ref`s resolve; operationIds unique |
| `tsc --strict` on `sdk-public-api.d.ts` | Compiles |
| Cross-document IDs and relative links | Checked with the Phase 1 ID checker extended to Phase 2 documents (see below) |

## 14. Phase 3 prerequisites

| ID | Prerequisite | Owner |
| --- | --- | --- |
| PR-01 | Review and sign off Phase 1 + Phase 2; move ADRs to Accepted or amend them (ADR-0002, 0004 and 0007 after their spikes) | Product owner + tech lead |
| PR-02 | Decide OD-01 (name/scope), OD-02 (licence), OD-03 (SaaS timing) | Leadership |
| PR-03 | Provide pilot traffic data (OQ-05) and rerun the capacity model | Pilot owner |
| PR-04 | Start the legal review (OQ-08/09) before any production telemetry | Legal |
| PR-05 | Fix INV-F07: restore placeholders in `.env.example` and **rotate the MongoDB Atlas password** (still present in the working tree) | Repo owner |
| PR-06 | Decide OD-06 (RLS) and OD-08 (pilot migration path) | Tech lead |
| PR-07 | Developer machines with Docker and Node 22; a staging host for the pilot integration (SPK-04) | Team |
| PR-08 | Phase 3 starts with spikes SPK-01…05, then the monorepo skeleton (`@obs/contracts` first, generated from the Phase 2 schema) | Tech lead |

## 15. Items not completed, and why

| Item | Reason |
| --- | --- |
| Acceptance of any decision | Requires stakeholders; no sign-off exists for Phase 1 either |
| Full OpenAPI for every catalogued endpoint | Deliberately representative: each category and every convention is specified. The remaining endpoints follow the same patterns and are added in Phase 3 together with their handlers, so the contract does not drift from the code |
| Measured performance (ClickHouse, SDK, ingest) | Phase 2 forbids building the services. Spikes SPK-01…05 are the first Phase 3 tasks |
| Exact browser support versions | Needs the SPK-02 compatibility run (OD-11) |
| Rewriting Phase 1 ADRs into the new ADR format | Avoids silent changes to Phase 1 artifacts (P1R-09) |
| Fixing INV-F07 | Outside Phase 2 scope and a user-owned file; listed as PR-05 |

**No production readiness is claimed.** Phase 2 delivers a design and contracts, not a working system.
