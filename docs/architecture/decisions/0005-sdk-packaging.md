# ADR-0005: SDK packaging

- **Decision ID:** ADR-0005
- **Status:** Proposed
- **Date:** 2026-12-10

## Context

The SDK must be framework-agnostic (P1), small (NFR-SDK-01) and extensible (EXT-01). The browser and server SDKs share pipeline logic. Framework integrations must not pull in each other.

## Problem

Which packages exist, and how do they depend on each other?

## Options considered

1. **A single package** with framework sub-paths (`@obs/sdk/react`). Simple to publish, but peer-dependency handling is awkward and every user sees every framework's types.
2. **The brief's layout:** `sdk-core`, `sdk-browser`, `sdk-react`, `sdk-nextjs`, `sdk-angular`, `sdk-vue`, `sdk-types`.
3. **Option 2, adjusted:**
   - `contracts` replaces `sdk-types` and also holds the JSON Schemas;
   - `node` is added;
   - Vue and Angular are deferred;
   - there is no vanilla package.

## Decision

Option 3: `@obs/contracts`, `@obs/core`, `@obs/browser`, `@obs/node`, `@obs/react`, `@obs/nextjs` (with a `/server` entry). `@obs/vue` and `@obs/angular` come later.

- npm workspaces monorepo.
- Lockstep majors.
- Framework packages use peer dependencies.

Details are in [sdk-architecture.md §1](../../phase-2/sdk-architecture.md#1-package-architecture).

## Reasons

- Every package has an independent consumer or dependency set.
- The server SDK reuses the core.
- Schemas are shared with the ingest validator.
- Vanilla JS needs nothing beyond `@obs/browser`.

## Consequences

- More packages to release; changesets automate it.
- Size budgets apply per entry point.

## Risks

- Lockstep majors force a major bump of every package for a change in one. Accepted for API clarity.

## Revisit when

- A framework integration needs an independent release cadence;
- or the package count becomes a maintenance burden.
