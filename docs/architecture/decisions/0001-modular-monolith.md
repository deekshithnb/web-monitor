# ADR-0001: Modular monolith with process roles

- **Status:** Proposed
- **Date:** 2026-12-10

## Context

The product needs ingest, processing, query, configuration, alerting and dashboard modules. The team is small. Capacity scenarios ([capacity §3](../../phase-1/capacity-and-volume-baseline.md#3-event-volume-throughput-and-storage-100-sampling)) show that small and medium customers fit on one node (≤ ~600 design EPS). Only large and enterprise customers need horizontal scale (~8,700 to ~113,000 design EPS before sampling).

## Decision

- Build **one deployable** (a Node.js/TypeScript service) made of modules with explicit interfaces.
- Select which modules run with a role flag: `ingest`, `query`, `alerts`, `all`.
- Enforce module boundaries with dependency rules in CI.
- Ship as a Docker image with a Compose file.
- The first release includes no message broker, no Redis and no Kubernetes. The triggers for adding each are defined in CAP-40 and [technology evaluation](../technology-evaluation.md) T4, T8 and T9.

## Consequences

- Faster delivery; one place for shared schemas; simple local development.
- Ingest scales by running more instances with `--role=ingest`.
- A module that later needs independent scaling (e.g. symbolication) can be extracted, because it already talks through an interface.
- **Risk:** boundaries erode without enforcement. The mitigation is NFR-MNT-06.

## Amendment (Phase 2, 2026-12-10, still Proposed)

Phase 2 refines this decision without changing it:

- A third process role, `worker`, handles scheduled jobs (retention, deletions, issue roll-up, later alert evaluation). Leadership among workers uses a PostgreSQL advisory lock.
- A future `processor` role exists only after a broker is introduced (ADR-0007).
- The comparison against service-oriented and microservice styles is in [system-architecture §4](../../phase-2/system-architecture.md#4-architecture-style-evaluation).
