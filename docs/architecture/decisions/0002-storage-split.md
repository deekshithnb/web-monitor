# ADR-0002: PostgreSQL for configuration, ClickHouse for telemetry

- **Status:** Proposed (pending the Phase 2 storage spike CAP-V2/V3 and NFR-DSH-01 on TE-4)
- **Date:** 2026-12-10

## Context

Telemetry is append-heavy, queried with percentiles and group-bys, and expires by retention class. Configuration (tenants, keys, users, rules) is relational and transactional. The prototype's MongoDB store limits each query to 50,000 events and computes percentiles in application code. That does not hold beyond small volumes.

## Decision

- **ClickHouse** stores raw events, spans and aggregates (materialized views), with TTL per table.
- **PostgreSQL** stores configuration, users, RBAC, alert rules and history, issue workflow and the audit log.
- Both sit behind repository interfaces: `TelemetryWriter` and `TelemetryReader` for telemetry, `ConfigRepository` for configuration. That keeps a PostgreSQL + TimescaleDB telemetry adapter possible for very small installs.
- Blobs (source maps, exports, spill files) go through a `BlobStore` interface. Implementations are the local disk and the S3 API.

## Consequences

- Two databases to operate. This is accepted because each fits its workload, and both run on one VM for small installs.
- Deletion by session (PRV-37) must use ClickHouse lightweight deletes or partition-aware mutations. This is designed in Phase 2.
- **Reversal condition:** if the Phase 2 spike misses NFR-DSH-01 or operations prove too costly for target customers, revisit with TimescaleDB as the default.
