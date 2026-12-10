# Phase 1 Completion Report

| Field | Value |
| --- | --- |
| Phase | 1: Requirements, Product Discovery and Foundation |
| Date | 2026-12-10 |
| Acceptance status | **Ready for review. Not yet accepted.** Every deliverable exists and the cross-checks pass. Acceptance requires sign-off on the open decisions listed in §8 (P2-01…P2-05). |

## 1. Project context (Step 2)

This repository (`web-monitor`) is an **existing observability prototype**:

- a browser script;
- a Node HTTP server;
- in-memory or MongoDB storage;
- a single-page dashboard;
- deployed to Vercel for testing.

A **pilot application repository** (Next.js storefront) was also inspected, read-only. Phase 1 treats the prototype as evidence and reusable logic, **not** as the product architecture. No application code, dependencies or monitoring tools were changed.

## 2. Completed work items and deliverables

| ID | Work item | Deliverable | Status |
| --- | --- | --- | --- |
| PH1-01 | Product requirements and feature catalogue | [product-requirements.md](product-requirements.md) | Done: 90 features (F-*), 15 metrics (M-*), 12 event categories (EV-*), 8 integration, 7 tenancy and 7 extensibility requirements |
| PH1-02 | Traffic, event volume and capacity baseline | [capacity-and-volume-baseline.md](capacity-and-volume-baseline.md), [tools/capacity-model.mjs](tools/capacity-model.mjs) | Done with **hypothetical** inputs; measured pilot data outstanding (OQ-05) |
| PH1-03 | Privacy, security and consent requirements | [privacy-and-security-requirements.md](privacy-and-security-requirements.md) | Done; legal items flagged ⚖ for qualified review |
| PH1-04 | Non-functional requirements and service targets | [non-functional-requirements.md](non-functional-requirements.md) | Done: 54 NFRs, each with target, measurement, validation, dependencies, acceptance |
| PH1-05 | Existing monitoring and technology landscape | [existing-monitoring-inventory.md](existing-monitoring-inventory.md) | Done for both repositories |
| — | Architecture boundaries | [../architecture/architecture-principles.md](../architecture/architecture-principles.md) | Done |
| — | Technology evaluation | [../architecture/technology-evaluation.md](../architecture/technology-evaluation.md) | Done (10 topics) |
| — | Decision records | [../architecture/decisions/](../architecture/decisions/README.md) | 4 ADRs, status Proposed |
| — | Assumptions, open questions, glossary | [assumptions-and-open-questions.md](assumptions-and-open-questions.md), [glossary.md](glossary.md) | Done |

**Supporting script:** `tools/capacity-model.mjs` (about 40 lines, no dependencies). It exists so that the capacity tables can be reproduced and re-run with measured inputs, instead of being hand-calculated. No other code was written.

## 3. Important findings

1. **Prototype SDK size:** 7.2 KB gzip, including `web-vitals` attribution, errors, fetch/XHR and navigation. This shows the 15 KB budget is realistic. The adopted target is 12 KB for the core and 15 KB with all collectors.
2. **Volume is dominated by network events** (36–57% of events, depending on the scenario). Sampling successful API calls separately (CAP-22/23) is the strongest cost lever.
3. **A single node is enough for small and medium customers** (≤ ~600 design EPS). This justifies a modular monolith without a broker (ADR-0001). The scale trigger is defined (CAP-40).
4. **The prototype's MongoDB store does not fit analytical workloads.** It is capped at 50,000 events per query, and percentiles are computed in application code. ClickHouse is proposed for telemetry, with PostgreSQL for configuration (ADR-0002, pending a spike).
5. **The proposed 99.9% availability target is not achievable on a single node.** Targets are now split by deployment profile (NFR-ING-01).
6. **Security findings in existing code** (they need action outside Phase 1):
   - **INV-F07:** this repository's working-tree `.env.example` contains a real MongoDB connection string with a password. It is not committed. Restore the placeholders and **rotate the password**.
   - **INV-F08:** the pilot publicly serves a dormant New Relic agent file containing account and license identifiers.
   - **INV-F01:** server-side monitoring variables are not passed to the pilot's Amplify runtime, so server monitoring would be silently off in production.
7. **The pilot has three overlapping monitoring approaches:** Faro (disabled, includes session replay), New Relic (dormant), and the prototype integration (on a branch only). The decommission candidates are listed. Nothing was removed.
8. **Pilot consent:** analytics is on by default for visitors outside consent-prompt regions. This needs legal confirmation (OQ-09).

## 4. Summaries

**Product requirements:**

- A framework-agnostic core SDK with plugin collectors.
- RUM, errors, API and custom events are Must.
- Tracing (W3C Trace Context and OTLP) and alerting are Should.
- Tenant hierarchy and scoping exist from the first schema. A multi-org UI and SaaS come later.
- Session replay, mobile SDKs, synthetic checks and request bodies are out of scope.

**Capacity assumptions:**

| Scenario | Design EPS (with 3× headroom) | Stored raw data at 14 days |
| --- | ---: | ---: |
| Small | 19 | 0.06 GB |
| Medium | 609 | 1.9 GB |
| Large | 8,744 | 27.5 GB |
| Enterprise, unsampled | 112,723 | 355 GB |

All inputs are hypothetical. The validation list is CAP-V1…V6.

**Privacy and security:**

- Five data classes.
- Query strings, IP addresses, raw UA strings, bodies, headers and GraphQL variables are not collected by default.
- Scrubbing happens twice, in the SDK and at ingest.
- A provider-independent consent adapter.
- Public browser keys and secret server keys.
- Tenant derived from the key on the server.
- Configurable retention per data class, with deletion and export workflows.

**NFRs:**

- SDK: ≤ 12 KB gzip core, ≤ 5 ms init on mobile lab, zero preflights, bounded memory.
- Ingest: 609 EPS at p95 < 100 ms on one node; 99.9% availability (HA profile).
- Dashboards: p95 < 3 s for 7-day ranges.
- Alerts: p95 < 2 min.
- Reliability: no silent loss, every drop counted.

**Architecture recommendations:**

- Modular monolith with role flags.
- ClickHouse and PostgreSQL behind storage interfaces.
- No Kafka, Redis or Kubernetes until the documented triggers are met.
- Docker Compose first.
- Open standards: W3C Trace Context, OTLP, OIDC and OpenMetrics.

## 5. Cross-document validation (Step 8)

| Check | Result |
| --- | --- |
| Every referenced ID is defined | **Pass.** A script scanned all docs: 401 distinct referenced IDs, all defined. The checker's 15 apparent misses were `PRV-01…14` and `PRV-05b`, which are defined in the last column of the field-review table. |
| Every feature has a requirement and priority | Pass (catalogue tables) |
| Every metric has a collection and validation method | Pass (M-01…M-15) |
| Every event category has a schema requirement | Pass (EV-01…EV-12) |
| Every privacy-sensitive field has a policy | Pass (PRV-01…PRV-14) |
| Every performance target has a measurement method | Pass (all NFR rows) |
| Every capacity estimate has documented assumptions | Pass (CAP-01…CAP-11, script) |
| Every major architecture recommendation is justified | Pass (T1–T9, ADR-0001…0004) |
| Every future integration has a boundary | Pass ([architecture §2.F](../architecture/architecture-principles.md#f-integration-layer)) |
| Multi-tenancy considered throughout | Pass (F-TEN, TEN, SEC-11/13/14, CAP-30, NFR-SEC-03, ADR-0003) |
| No single customer or framework assumed | Pass. Pilot-specific items are confined to the inventory and marked as pilot. |

### Contradictions found and resolved

| # | Issue | Resolution |
| --- | --- | --- |
| C1 | The brief's 15 KB SDK target vs plugin add-ons | Split into a 12 KB core and 15 KB with all collectors (NFR-SDK-01) |
| C2 | 99.9% availability vs a single-node default deployment | Targets per profile (NFR-ING-01) |
| C3 | "≤ 5 ms per page" was not measurable as stated | Split into init and ongoing cost on a defined lab (NFR-SDK-02) |
| C4 | F-TEN-09 referenced the retention IDs instead of the deletion and export IDs | Corrected to PRV-38/39 |
| C5 | Buffering while consent is pending (PRV-20) vs offline buffering (CAP-24) | Different limits on purpose: 50 events pending consent, 100 events offline. Both documented |

### Gaps remaining (documented, not blocking)

| # | Gap | Where it will be handled |
| --- | --- | --- |
| G1 | No dashboard accessibility (WCAG) or localisation NFRs | Add in the dashboard phase (proposed: WCAG 2.2 AA) |
| G2 | Browser support versions for LCP/INP/CLS in Firefox and Safari need exact confirmation | Phase 2 compatibility spike (NFR-CMP-01) |
| G3 | Storage compression and aggregate ratios are unvalidated | CAP-V2/V3 spike |
| G4 | Exact OTel web SDK size is unmeasured (ADR-0004 rationale) | Phase 2 spike |
| G5 | Legal positions (⚖) are not reviewed | OQ-08, OQ-09 |

## Traceability matrix

Columns follow the chain Feature → Requirement → Privacy → NFR → Validation. "Requirement" lists the metric, event, integration or capacity requirements that make the feature concrete.

| Feature | Requirement IDs | Privacy | NFR | Validation method |
| --- | --- | --- | --- | --- |
| F-RUM-01 | M-01, M-02, M-03, EV-01 | PRV-11 | NFR-SDK-02, NFR-SDK-09 | DevTools/Lighthouse comparison ±10%; Playwright interaction fixtures |
| F-RUM-02 | M-04, M-05, EV-01 | — | NFR-SDK-09 | DevTools/Lighthouse ±10% |
| F-RUM-03 | M-06, M-07, EV-02 | — | NFR-SDK-09 | Fixture server with injected phase delays |
| F-RUM-04 | M-08, EV-03 | PRV-02 | NFR-SDK-05 | Fixture page with known assets |
| F-RUM-05 | M-09, M-10, EV-04 | PRV-11 | NFR-SDK-02 | Busy-loop fixture |
| F-RUM-06 | M-11, EV-02 | PRV-01, PRV-02 | NFR-SDK-05 | Compare with access logs ±5% |
| F-RUM-07 | M-01…M-07 by route | PRV-01 | NFR-DSH-01 | Dashboard benchmark on TE-4 |
| F-RUM-08 | EV envelope | PRV-05 | NFR-SDK-04 | Unit tests: rotation and storage location |
| F-RUM-09 | EV envelope, processing | PRV-03, PRV-04 | NFR-ING-08 | Fixture corpus; IP not stored |
| F-RUM-10 | M-01, M-02 | PRV-11 | NFR-SDK-09 | SPA fixture |
| F-ERR-01, F-ERR-02 | EV-05 | PRV-08 | NFR-SDK-07, NFR-REL-01 | Fixture throws and rejects |
| F-ERR-03 | EV-05 | PRV-02 | NFR-SDK-07 | Broken image/script fixture |
| F-ERR-04 | EV-05 | PRV-08 | NFR-SDK-07 | Unit test (off by default) |
| F-ERR-05 | EV-05 | PRV-09 | NFR-SDK-07 | Unit test |
| F-ERR-06 | INTG-06 | PRV-08 | NFR-MNT-06, NFR-CMP-03/05 | Example apps |
| F-ERR-07 | EV-05 | PRV-08 | NFR-SDK-09 | Stack fixtures per engine |
| F-ERR-08 | Processing | SEC-12 | NFR-ING-08 | Symbolication fixtures; p95 < 200 ms |
| F-ERR-09 | EV-05 | — | NFR-SDK-07 | Error-loop fixture |
| F-ERR-10, F-ERR-11 | EV-05 | PRV-05 | NFR-DSH-01 | Dashboard benchmark |
| F-ERR-12 | EV-05 | PRV-10 | NFR-SDK-04 | Unit test: selector only, last 20 |
| F-ERR-13 | Config store | SEC-09 | NFR-SEC-03 | Workflow integration test |
| F-API-01, F-API-02 | M-13, EV-06 | PRV-02, PRV-06 | NFR-SDK-08 | Contract suite across input forms |
| F-API-03 | M-13, M-14, EV-06 | — | NFR-SDK-09 | Mock server delays ±5 ms |
| F-API-04 | EV-06 | — | NFR-SDK-05 | Fixture with known sizes |
| F-API-05 | EV-06 | PRV-02, MASK-06 | NFR-DSH-03 | Templating unit tests |
| F-API-06 | EV-06 | PRV-07 | NFR-SDK-08 | GraphQL mock with errors in 200 responses |
| F-API-07 | EV-06 | PRV-13 | NFR-SDK-08 | Exclusion unit tests |
| F-API-08 | EV-06 | PRV-06 | — | Header pattern unit test |
| F-API-09 | F-TRC-02 | SEC-10 | NFR-SDK-06 | Allowlist test (no CORS errors) |
| F-API-10 | M-15, EV-11 | PRV-02 | NFR-SRV-01, NFR-SRV-02 | Fake-timer unit tests; fault injection |
| F-TRC-01…F-TRC-06 | EV-09, INTG-08 | SEC-10 | NFR-ING-07 | End-to-end trace test (browser → server → upstream) |
| F-TRC-07 | EV-09 | SEC-13 | NFR-DSH-02 | Waterfall benchmark |
| F-CEV-01…F-CEV-03 | EV-07, EV-08, EV-09 | PRV-12 | NFR-SDK-07 | Schema validation tests |
| F-CEV-04 | EV-07 | PRV-12 | NFR-ING-03 | Cardinality-limit tests |
| F-CEV-05 | EV envelope | PRV-05b, PRV-12 | — | Unit tests; Admin-only enablement audit (SEC-16) |
| F-DSH-01…F-DSH-06, F-DSH-09 | Query API | SEC-07, SEC-13, SEC-20 | NFR-DSH-01, NFR-DSH-03, NFR-DSH-04 | Benchmark suite on TE-4; XSS corpus |
| F-DSH-07 | EV-09 | SEC-13 | NFR-DSH-02 | Benchmark |
| F-DSH-08 | Aggregates | PRV-31 | NFR-DSH-01, NFR-DSH-04 | 90-day benchmark |
| F-DSH-10, F-DSH-11 | Query API | SEC-07 | NFR-DSH-01 | Benchmark |
| F-DSH-12 | Query API | SEC-08, SEC-16 | NFR-DSH-03 | Export audit test |
| F-ALR-01…F-ALR-06 | Alert engine, EXT-04 | SEC-09, SEC-14 | NFR-ALR-01…03 | Injected-condition end-to-end test |
| F-TEN-01, F-TEN-02 | TEN-01, TEN-02 | SEC-11, SEC-13 | NFR-SEC-03 | Cross-tenant test suite |
| F-TEN-03 | TEN-03 | SEC-01…SEC-04 | NFR-SEC-04 | Key lifecycle tests |
| F-TEN-04 | TEN-04 | SEC-07, SEC-09 | NFR-SEC-03 | RBAC tests |
| F-TEN-05, F-TEN-06 | TEN-05, EXT-06 | SEC-22, PRV-16 | NFR-SEC-01 | Config validation tests |
| F-TEN-07 | TEN-01, TEN-07 | PRV-40 | — | Deferred (Could) |
| F-TEN-08 | TEN-06, CAP-30 | — | NFR-ING-04 | Quota tests |
| F-TEN-09 | — | PRV-38, PRV-39 | — | Deletion report test |
| F-SDK-01, F-SDK-02 | INTG-01, EXT-01 | — | NFR-SDK-01, NFR-MNT-06 | Size budget in CI; dependency rules |
| F-SDK-03 | INTG-02 | PRV-20…PRV-25 | NFR-SDK-03 | Consent state-machine tests |
| F-SDK-04 | EXT-06 | MASK-01…MASK-09 | NFR-SEC-01 | Masking corpus: 0 leaks, < 1% false positives |
| F-SDK-05 | INTG-03, CAP-21, CAP-25, CAP-27 | — | NFR-SDK-05, NFR-SDK-06 | Network log tests |
| F-SDK-06 | INTG-07 | SEC-03, SEC-04 | NFR-SRV-01…03 | Unit + fault injection + pilot |
| F-SDK-07 | INTG-06 | — | NFR-CMP-03…05 | Example apps |
| F-SDK-08 | INTG-03, INTG-04 | SEC-03 | NFR-CMP-04 | Pilot validation |
| F-DAT-01 | EV envelope | — | NFR-MNT-03 | Versioned fixture tests |
| F-DAT-02 | Processing | PRV-17 | NFR-ING-08 | Fixture corpus |
| F-DAT-03 | CAP-10, CAP-11 | PRV-30…PRV-36 | NFR-DSH-04 | TTL tests |
| F-DAT-04 | Aggregates | — | NFR-DSH-01 | Benchmark |
| F-DAT-05 | — | PRV-37, PRV-38 | — | Deletion tests |
| F-DAT-06 | — | PRV-36, SEC-18 | NFR-REL-06 | Restore drill |
| F-INT-01 | INTG-08 | SEC-04 | NFR-ING-02 | OTLP compatibility tests |
| F-INT-02 | EXT-05 | SEC-05 | — | OIDC integration test |
| F-INT-03 | EXT-04 | SEC-14 | NFR-ALR-03 | Plugin contract test |
| F-INT-04 | EXT-03, CAP-41 | — | NFR-MNT-06 | Adapter contract test |

## 6. Outstanding questions

The top blockers are listed below. The full list (OQ-01…OQ-14) is in [assumptions-and-open-questions.md](assumptions-and-open-questions.md).

- **OQ-02:** licence model.
- **OQ-03:** whether SaaS comes within 12 months.
- **OQ-05:** measured pilot traffic.
- **OQ-08/09:** legal roles and consent basis.
- **OQ-14:** serverless platforms to support.

## 7. Risks

| Risk | Source | Mitigation |
| --- | --- | --- |
| Capacity inputs are hypothetical | AS-05 | CAP-V1…V6 before sizing sign-off |
| Operating two databases deters small customers | AS-07 | TimescaleDB adapter option (ADR-0002) |
| Personal data leaks through unknown patterns | R-SEC-01 | Double scrubbing, corpus tests, deletion tools |
| Cross-tenant exposure | R-SEC-04 | ADR-0003 query builder plus tests |
| Credentials in repositories (observed) | INV-F07, INV-F08 | Rotate, secret scanning (NFR-SEC-04) |
| Pilot-specific logic leaks into the core | AS-01 | NFR-MNT-06 dependency rules |
| Team capacity vs scope | AS-06 | MoSCoW priorities; modular monolith |

## 8. Phase 2 prerequisites

| ID | Prerequisite | Owner |
| --- | --- | --- |
| P2-01 | Review and sign off this documentation set; move ADR-0001…0004 to Accepted or amend them | Product owner + tech lead |
| P2-02 | Answer OQ-01, OQ-02, OQ-03, OQ-07, OQ-14 | Product owner / leadership |
| P2-03 | Provide pilot traffic data (OQ-05) and rerun `tools/capacity-model.mjs` | Pilot owner |
| P2-04 | Start the legal review of the ⚖ items (OQ-08, OQ-09) in parallel; it must finish before production data collection | Legal |
| P2-05 | Fix the security findings INV-F07 (restore `.env.example` placeholders, rotate the database password) and INV-F01 (pilot Amplify variables) | Repo owners |

**Recommended Phase 2 starting point:** two time-boxed spikes, about 3 days each:

1. **Storage spike:** ClickHouse vs TimescaleDB on TE-4 with 50 M synthetic events. This validates CAP-V2/V3, NFR-DSH-01 and ADR-0002.
2. **SDK skeleton:** the plugin core plus the transport and consent adapter, ported from the prototype collectors (INV-R1). This validates NFR-SDK-01/02 and the browser support matrix (G2).

Then write the event schema v1 (F-DAT-01) and the ingest OpenAPI contract.

## 9. Phase 1 acceptance

| Criterion | Status |
| --- | --- |
| All five work items addressed | Yes |
| All required documents created | Yes (no empty documents) |
| Requirements have unique identifiers | Yes |
| Capacity assumptions transparent | Yes (table + script) |
| Privacy and consent rules documented | Yes (legal review pending) |
| NFRs measurable | Yes |
| Existing monitoring inventoried | Yes (both repositories) |
| Extensibility and multi-tenancy addressed | Yes |
| Major technical recommendations have trade-offs | Yes |
| Cross-document consistency checked | Yes (§5) |
| Open questions explicit | Yes |
| Phase 2 prerequisites documented | Yes |

The platform is **not** production-ready, and Phase 1 does not claim it is. Phase 1 establishes requirements and design readiness only.
