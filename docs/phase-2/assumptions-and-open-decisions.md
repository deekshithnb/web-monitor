# Phase 2 – Assumptions, Phase 1 Review and Decision Log

## 1. Phase 1 review (execution step 2)

| Check | Result |
| --- | --- |
| All 9 Phase 1 documents present | Yes (`docs/phase-1/`), plus `tools/capacity-model.mjs` |
| Architecture documents present | Yes: principles, technology evaluation, ADR-0001…0004 |
| Committed | Yes, commit `9047b67` ("updated document") |
| Phase 1 accepted / signed off? | **No evidence.** Every ADR is still `Proposed`. Phase 1 prerequisites P2-01…P2-05 have not been reported as done, and no open question (OQ-01…14) has an answer in the repository |
| Consequence | Phase 1 content is treated as **proposed input**. Phase 2 builds on it without changing it silently. Every Phase 2 decision is **Proposed**, and nothing here is presented as confirmed |

### 1.1 Findings from the review (P1R)

| ID | Finding | Type | Resolution in Phase 2 |
| --- | --- | --- | --- |
| P1R-01 | Phase 1 is not signed off; all ADRs are Proposed | Process gap | Recorded; Phase 3 prerequisite PR-01 |
| P1R-02 | Measured pilot traffic is still missing (OQ-05); capacity is hypothetical | Information gap | Designs sized from the hypothetical scenarios with explicit stage triggers; spikes SPK-01/03 |
| P1R-03 | **Contradiction:** CAP-27 (SDK compresses batches > 4 KB) vs NFR-SDK-06 (no CORS preflight). `Content-Encoding` on a cross-origin request makes it non-simple, which triggers a preflight | Contradiction | Resolved: compress only for same-origin endpoints or server SDKs ([SDK §6](sdk-architecture.md#6-performance-controls)). CAP-27's intent (save bandwidth) remains for proxied and server traffic |
| P1R-04 | Role naming: Phase 1 SEC-07 uses "Member"; the Phase 2 brief uses "Developer" | Terminology | Resolved: "Developer" = Phase 1 "Member", same permissions ([API §5](api-and-multi-tenant-architecture.md#5-authorization-model)) |
| P1R-05 | EV-11 `server-span` would duplicate `http_request` (server initiator) and `span` | Design overlap | Resolved: EV-11 is merged into `http_request` with `initiator = server`; spans are reserved for tracing ([data §2](data-architecture-and-event-schemas.md#2-event-categories)) |
| P1R-06 | NFR-ING-06 (≥ 99.9% dedup in queries) cannot be guaranteed across multiple ingest instances without shared state | Requirement at risk | Met for single instance; OD-04 for multi-instance |
| P1R-07 | PRV-05 stores `session_id` in `sessionStorage`, which is per tab. A "session" in Phase 1 capacity maths implied per user visit | Definition gap | Accepted: session = per-tab browsing session (glossary meaning kept). Capacity impact: sessions/day may be higher than the CAP inputs (multi-tab users), while events/day is unaffected because it is driven by page views |
| P1R-08 | PRV-05b's per-project hashing salt must be delivered to the browser, so hashing gives weak pseudonymisation (dictionary attacks on emails are possible) | Privacy risk | Documented (threat TH-14); OD-09 |
| P1R-09 | Phase 1 ADRs use a shorter format than the Phase 2 brief requires (no explicit Problem, Options, Reasons or Risks headings). Options live in `technology-evaluation.md` | Format gap | Not rewritten, to avoid silent changes; ADR-0001 got a dated amendment; the new ADRs 0005–0009 use the full format. Normalise the format when Phase 1 is signed off |
| P1R-10 | The security finding INV-F07 (a real MongoDB credential in this repository's `.env.example`) is still present in the working tree | Open security issue | Not changed by Phase 2 (outside scope and the user's file); repeated as Phase 3 prerequisite PR-05 |
| P1R-11 | Phase 1 technology evaluation deferred T10 (dashboard framework) | Deferred decision | Proposed here: React + Vite SPA + ECharts ([system §5](system-architecture.md#5-technology-choices-summary)) |

## 2. Phase 2 assumptions

| ID | Assumption | Impact if wrong |
| --- | --- | --- |
| AS2-01 | Phase 1 requirements will be accepted largely as written | Rework of affected sections |
| AS2-02 | `@obs/` is a placeholder package scope (OQ-01) | Rename only |
| AS2-03 | Node.js 22 LTS and PostgreSQL 16+ are available in all target environments | Version adjustments |
| AS2-04 | The ClickHouse LTS release current at Phase 3 start supports lightweight `DELETE`, `quantilesTDigestWeighted`, `Map` columns and native `BACKUP` (all present in recent LTS lines; verify in SPK-01) | Alternative deletion/backup approach |
| AS2-05 | The same-origin proxy is the recommended integration; direct-to-ingest with public keys is also supported (OQ-07 not answered, so both are designed) | — |
| AS2-06 | Self-hosted single-organization deployments come first (AS-02), so SaaS self-service sign-up endpoints exist in the contract but are disabled by default | — |
| AS2-07 | Alerting behaviour, notification channels and the full dashboard UI are later phases; Phase 2 defines their data model and API contracts only | — |

## 3. Decision log (Phase 2)

All entries are **Proposed**.

| ID | Decision | Where | ADR |
| --- | --- | --- | --- |
| D2-01 | Modular monolith with `ingest`, `api`, `worker` roles | System §1, §4 | 0001 (amended) |
| D2-02 | Fastify 5 + Ajv (JSON Schema 2020-12) | System §5 | 0006 |
| D2-03 | Packages: contracts, core, browser, node, react, nextjs (vue/angular later) | SDK §1 | 0005 |
| D2-04 | Plugin model = one `Integration` interface + hooks + processors | SDK §4 | 0005 |
| D2-05 | Batch wire format with shared `sdk` + `resource`; `schema: MAJOR.MINOR`; unknown properties stripped | Data §1–3 | 0006 |
| D2-06 | Typed ClickHouse tables + generic `custom_events`; ReplacingMergeTree; per-row TTL; 1m/1h aggregates via materialized views | Data §6 | 0002 |
| D2-07 | Issues: fingerprints in ClickHouse, workflow in PostgreSQL, roll-up by the worker | Data §6.4 | — |
| D2-08 | In-process queue + disk spool; ack after enqueue; not exactly-once | Ingestion §3, §6 | 0007 |
| D2-09 | Two hosts: `ingest.*` and `app.*`; the dashboard is a same-origin SPA | API §1 | — |
| D2-10 | OIDC + local accounts + server sessions + PATs; separate key system for ingestion | API §3–4 | 0008 |
| D2-11 | RBAC with 4 roles and a permission map; projects are the isolation unit for users | API §5–6 | 0003 |
| D2-12 | One Docker image, Compose for M1/M2, Caddy TLS | Deployment §2 | 0009 |
| D2-13 | External OpenMetrics-compatible monitoring plus a canary for self-monitoring | Deployment §4 | — |
| D2-14 | Dashboard: React + Vite SPA, ECharts | System §5 | — |

## 4. Open architectural decisions

| ID | Decision needed | Options | Information missing | Default if undecided |
| --- | --- | --- | --- | --- |
| OD-01 | Product name / package scope (= OQ-01) | — | Business decision | `@obs/` placeholder |
| OD-02 | Licence (= OQ-02); affects whether the TimescaleDB adapter (TSL) is viable | Open source / open core / proprietary | Business decision | Avoid TSL-only features |
| OD-03 | SaaS within 12 months (= OQ-03) | Yes → multi-org self-service and quotas earlier | Business decision | Self-hosted first |
| OD-04 | Cross-instance dedup | (a) accept the measured rate; (b) a shared dedup set in Valkey with a 10 min TTL; (c) a ClickHouse dedup table before the MVs (needs a two-step write) | Measured cross-instance retry rate (SPK-03 + first multi-instance staging) | (a) when the rate is < 0.1% |
| OD-05 | Shared rate limiting and cache across ingest instances | Per-instance buckets ÷ N vs Valkey | Number of instances in real deployments | Per-instance |
| OD-06 | PostgreSQL RLS in v1 | Enable now vs later | Team capacity; effort is moderate | Enable for `projects`, `api_keys`, `issues`, `project_settings` |
| OD-07 | ClickHouse row policies as an extra guard | Yes / no | SPK-01 overhead measurement | No (builder + tests) |
| OD-08 | v0 (prototype) → v1 adapter for the pilot migration | Temporary adapter vs re-integrating the pilot on the v1 SDK | Pilot timeline (OQ-13) | Re-integrate; adapter only if the pilot cannot switch at once |
| OD-09 | Hashed user ids (PRV-05b) | Browser HMAC with a public salt / server-side hashing with a secret salt / not offered | OQ-11, legal review | Not offered in v1 |
| OD-10 | Per-environment access control for users | Not needed (projects isolate) / environment-scoped roles | Customer requirement | Not in v1 |
| OD-11 | Exact browser versions per metric (Phase 1 G2) | — | SPK-02 compatibility run | Report missing, never estimate |
| OD-12 | Synchronous spool write before ack (zero-loss mode) | Off / opt-in | SPK-03 cost measurement | Off |
