# ADR-0007: Ingestion and processing model

- **Decision ID:** ADR-0007
- **Status:** Proposed (pending SPK-03)
- **Date:** 2026-12-10

## Context

Expected volumes are ≤ ~600 design EPS per small/medium deployment (CAP §3). The product has a small team and must be simple to operate (P13). Browser delivery is best effort by nature.

## Problem

How do accepted events reach storage, and what are the delivery semantics?

## Options considered

1. In-process bounded queue → processor chain → batched writer, plus a disk spool.
2. PostgreSQL table as a queue (`SKIP LOCKED`).
3. Redis/Valkey Streams.
4. A dedicated broker (Redpanda/Kafka, NATS JetStream).

See [ingestion §6](../../phase-2/ingestion-and-processing-architecture.md#6-queue-and-buffering-evaluation).

## Decision

Option 1 for v1:

- acknowledge `202` after enqueue;
- at-least-once from processing to ClickHouse (retry + spool);
- dedup by `event_id` (LRU + `ReplacingMergeTree`);
- explicitly **not exactly-once**.

The broker (option 4) is introduced at the CAP-40 trigger behind the unchanged `ProcessorChain` boundary.

## Reasons

- Lowest complexity and cost.
- Its throughput is adequate for the target scenarios.
- The spool covers store outages.
- Option 2 overloads the configuration database.
- Option 3 adds a service without solving durability better than the spool at this scale.

## Consequences

- A process crash loses ≤ about 2 s of accepted events per instance.
- In multi-instance setups, aggregates can include rare duplicates (OD-04).

## Risks

- Loss on crash is unacceptable to a customer. Mitigation: a broker profile (M5) or a synchronous spool write before ack (a configurable option to evaluate in SPK-03).

## Revisit when

- Design EPS > 5,000 per deployment;
- or a zero-loss SLA is required;
- or processing must scale separately.
