# Architecture Decision Records

Format: short [MADR](https://adr.github.io/madr/)-style records. One decision per file. Status values are Proposed, Accepted, Superseded or Rejected.

Only decisions that must be fixed during Phase 1, because later work depends on them, are recorded here. Everything else stays a recommendation in [technology-evaluation.md](../technology-evaluation.md).

| ADR | Title | Status |
| --- | --- | --- |
| [0001](0001-modular-monolith.md) | Modular monolith with process roles; no broker, Redis or Kubernetes in the first release | Proposed |
| [0002](0002-storage-split.md) | PostgreSQL for configuration, ClickHouse for telemetry, behind storage interfaces | Proposed (pending the Phase 2 storage spike) |
| [0003](0003-tenant-isolation-model.md) | Shared storage with mandatory tenant columns and a single scoped query builder | Proposed |
| [0004](0004-open-standards-tracing.md) | W3C Trace Context and OTLP/HTTP; no proprietary tracing format | Proposed |

The status changes to **Accepted** when the product owner and tech lead sign off (Phase 2 prerequisite P2-01).
