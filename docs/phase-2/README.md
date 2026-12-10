# Phase 2: Architecture and Technical Design

> **Parked for now (2026-12-10).** The next build is the reduced [Lean v1](../lean-v1/README.md) plan: one site, MongoDB, Next.js dashboard ([ADR-0010](../architecture/decisions/0010-lean-v1-scope.md)). This design applies again when a revisit trigger in Lean v1 §10 is met.

Phase 2 turns the [Phase 1 requirements](../phase-1/README.md) into an implementation-ready architecture. **No product code is implemented.** The machine-readable contracts below are architecture artifacts.

| # | Document | Work item |
| --- | --- | --- |
| 1 | [system-architecture.md](system-architecture.md): components, boundaries, style evaluation, 9 Mermaid diagrams, scaling stages | PH2-01 |
| 2 | [sdk-architecture.md](sdk-architecture.md): packages, init, collectors, plugins, framework contracts, performance controls, public API | PH2-02 |
| 3 | [data-architecture-and-event-schemas.md](data-architecture-and-event-schemas.md): envelope, event schemas, versioning, PostgreSQL + ClickHouse design, lifecycle, isolation | PH2-03 |
| 4 | [ingestion-and-processing-architecture.md](ingestion-and-processing-architecture.md): ingest API, lifecycle, delivery semantics, processors, dedup, queue choice, query strategy | PH2-04 |
| 5 | [api-and-multi-tenant-architecture.md](api-and-multi-tenant-architecture.md): API catalogue and conventions, auth, credentials, RBAC, tenancy, security, threat model | PH2-05 |
| 6 | [deployment-and-validation-strategy.md](deployment-and-validation-strategy.md): local stack, deployment models, environments, self-monitoring, CI/CD, testing, validation, spikes | PH2-06 |
| 7 | [assumptions-and-open-decisions.md](assumptions-and-open-decisions.md): Phase 1 review, assumptions, decision log, open decisions | — |
| 8 | [requirements-traceability-matrix.md](requirements-traceability-matrix.md) | — |
| 9 | [phase-2-completion-report.md](phase-2-completion-report.md) | — |

Contracts ([contracts/](contracts/)):

| Artifact | Format |
| --- | --- |
| [schemas/telemetry-batch.v1.schema.json](contracts/schemas/telemetry-batch.v1.schema.json) | JSON Schema 2020-12 |
| [openapi/ingest-api.v1.yaml](contracts/openapi/ingest-api.v1.yaml) | OpenAPI 3.1 |
| [openapi/platform-api.v1.yaml](contracts/openapi/platform-api.v1.yaml) | OpenAPI 3.1 (representative endpoints + shared conventions) |
| [typescript/sdk-public-api.d.ts](contracts/typescript/sdk-public-api.d.ts) | TypeScript declarations |
| [examples/](contracts/examples/) | Browser and server batches |

The checks below validate the examples against the schema (including negative cases), resolve the OpenAPI `$ref`s and type-check the `.d.ts`:

```bash
node docs/phase-2/tools/validate-contracts.mjs
```

```bash
npx tsc --noEmit --strict --lib es2020,dom docs/phase-2/contracts/typescript/sdk-public-api.d.ts
```

Architecture decision records: [../architecture/decisions/](../architecture/decisions/README.md) (ADR-0001…0009, all Proposed). The diagrams are kept inline in the documents (Mermaid), so there is a single copy instead of a separate `diagrams/` folder.
