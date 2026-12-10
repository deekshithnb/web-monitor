# ADR-0006: Event schema design

- **Decision ID:** ADR-0006
- **Status:** Proposed
- **Date:** 2026-12-10

## Context

Many event types; old SDKs in the field for a long time; volume-sensitive payloads; tenant fields must not be trusted from clients (SEC-11).

## Problem

What wire format, versioning and validation approach?

## Options considered

1. **OTLP for everything** (logs/metrics/spans). It is standard, but heavy for browsers and has poor ergonomics for RUM events. There is no OTel RUM semantic standard that is stable enough to adopt fully.
2. **One flat event per type, each repeating all context.** Simple, but larger payloads.
3. **A batch with shared `sdk` + `resource`**, plus events with a small envelope and a type-specific `data` object. JSON Schema 2020-12 validates it, with `schema: "MAJOR.MINOR"` versioning.

## Decision

Option 3 ([schema](../../phase-2/contracts/schemas/telemetry-batch.v1.schema.json), [data §1–3](../../phase-2/data-architecture-and-event-schemas.md)).

- OTLP is used only for traces from backends (ADR-0004).
- Unknown properties are stripped. Unknown types are rejected per event.
- Two majors are supported through upgraders.

## Reasons

- The resource-level fields remove repetition.
- JSON Schema is shared between SDK tests, the ingest validator and the docs.
- Minor additions never break old SDKs.

## Consequences

- An upgrader per old major must be maintained.
- Platform API field names are camelCase, while the ingest wire format is snake_case (documented).

## Risks

- Ajv performance at high EPS. Mitigation: compiled validators, with the envelope checked first; measured in SPK-03.

## Revisit when

- OpenTelemetry publishes stable browser/RUM semantic conventions and a lightweight web exporter;
- or validation cost exceeds 20% of ingest CPU.
