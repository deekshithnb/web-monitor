# Architecture Decision Records

Format: short [MADR](https://adr.github.io/madr/)-style records. One decision per file. Status values are Proposed, Accepted, Superseded or Rejected.

Phase 2 asked for files named `ADR-001-…`. To avoid renaming the Phase 1 records (which other documents link to), the existing four-digit scheme continues. The table below maps the requested names to the actual records.

| ADR | Title | Status | Requested name (Phase 2 brief) |
| --- | --- | --- | --- |
| [0001](0001-modular-monolith.md) | Modular monolith with process roles (amended in Phase 2: `worker` role) | Proposed | ADR-001 architecture style |
| [0002](0002-storage-split.md) | PostgreSQL for configuration, ClickHouse for telemetry, behind storage interfaces | Proposed (pending SPK-01) | ADR-004 primary database, ADR-005 analytical storage |
| [0003](0003-tenant-isolation-model.md) | Shared storage with mandatory tenant columns and a scoped query builder | Proposed | (multi-tenancy) |
| [0004](0004-open-standards-tracing.md) | W3C Trace Context and OTLP/HTTP | Proposed (pending SPK-05) | (tracing) |
| [0005](0005-sdk-packaging.md) | SDK packaging | Proposed | ADR-002 frontend SDK packaging |
| [0006](0006-event-schema-design.md) | Event schema design | Proposed | ADR-003 event schema design |
| [0007](0007-ingestion-processing-model.md) | Ingestion and processing model | Proposed (pending SPK-03) | ADR-006 ingestion processing model |
| [0008](0008-authentication-strategy.md) | Authentication strategy | Proposed | ADR-007 authentication strategy |
| [0009](0009-deployment-model.md) | Deployment model | Proposed | ADR-008 deployment model |
| [0010](0010-lean-v1-scope.md) | Lean v1 scope: one site, MongoDB, Next.js dashboard. Sets aside 0002, 0003, 0005, 0007, 0008, 0009 for now | Accepted | — |
| [0011](0011-self-hosted-toolkit.md) | Self-hosted copy per project; script tag and instrumentation kit | Accepted | — |

**Only ADR-0010 and ADR-0011 are Accepted**, on the project owner's direction to build a lean v1 first and then make it reusable. Phase 1 sign-off (P2-01) has not happened, and several decisions wait for validation spikes. Acceptance requires product owner and tech lead approval (Phase 3 prerequisite PR-01).
