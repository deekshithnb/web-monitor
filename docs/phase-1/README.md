# Phase 1: Requirements, Product Discovery and Foundation

Phase 1 defines **what** the frontend observability product must do and **how well**, before any production implementation. The prototype code in this repository (`src/`, `server.mjs`, `lib/`) is left unchanged and serves as evidence.

Read in this order:

| # | Document | Work item | Purpose |
| --- | --- | --- | --- |
| 1 | [product-requirements.md](product-requirements.md) | PH1-01 | Vision, users, feature catalogue (F-*), metrics (M-*), events (EV-*), multi-tenancy, extensibility |
| 2 | [capacity-and-volume-baseline.md](capacity-and-volume-baseline.md) | PH1-02 | Sizing scenarios, formulas, volume controls, scaling triggers (CAP-*) |
| 3 | [privacy-and-security-requirements.md](privacy-and-security-requirements.md) | PH1-03 | Data classes, masking, consent, auth, isolation, retention (PRV-*, SEC-*, MASK-*) |
| 4 | [non-functional-requirements.md](non-functional-requirements.md) | PH1-04 | Measurable targets (NFR-*) |
| 5 | [existing-monitoring-inventory.md](existing-monitoring-inventory.md) | PH1-05 | Prototype and pilot inventory, reuse and decommission candidates (INV-*) |
| 6 | [assumptions-and-open-questions.md](assumptions-and-open-questions.md) | — | AS-* and OQ-* register |
| 7 | [glossary.md](glossary.md) | — | Terminology |
| 8 | [phase-1-completion-report.md](phase-1-completion-report.md) | — | Findings, traceability matrix, gaps, Phase 2 prerequisites |

Architecture documents (shared with later phases):

- [architecture-principles.md](../architecture/architecture-principles.md): principles and module boundaries
- [technology-evaluation.md](../architecture/technology-evaluation.md): alternatives and trade-offs
- [decisions/](../architecture/decisions/README.md): ADR-0001…0004 (Proposed)

To regenerate the capacity tables with different inputs:

```bash
node docs/phase-1/tools/capacity-model.mjs
```
