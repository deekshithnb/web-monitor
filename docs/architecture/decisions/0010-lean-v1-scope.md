# ADR-0010: Lean v1 scope

- **Decision ID:** ADR-0010
- **Status:** Accepted (project owner direction, 2026-12-10)
- **Date:** 2026-12-10

## Context

Phases 1 and 2 designed a multi-tenant platform: organizations, projects, users and roles, PostgreSQL + ClickHouse, a separate React dashboard and published SDK packages. The current need is narrower: monitor one site (elementvape) and see its errors, traces, logs and performance data. The project should stay free to run, and the working prototype already uses MongoDB Atlas.

## Problem

What should be built first, and with which storage?

## Options considered

1. **Build the Phase 2 design.** Covers future needs, but needs two databases and a server to run them, and spends most of the effort on tenancy and accounts that one site does not need.
2. **Keep extending the prototype `server.mjs`.** Cheapest, but it does not run on Vercel without changes, and its single HTML page does not scale to detail views.
3. **Lean v1:** one Next.js app (ingest + dashboard), MongoDB only, one site, one password; errors, traces, logs and telemetry with detail pages.

## Decision

Option 3, as described in [Lean v1](../../lean-v1/README.md).

For the duration of lean v1, this decision **sets aside**:

- ADR-0002 (PostgreSQL + ClickHouse): MongoDB is the only store.
- ADR-0003 (tenant isolation): one site, no tenant model.
- ADR-0005 (SDK packages): the browser script and the elementvape server code stay as they are, not published packages.
- ADR-0007 (ingestion model): the ingest route writes directly to MongoDB.
- ADR-0008 (authentication): one dashboard password.
- ADR-0009 (deployment): Vercel + Atlas.

ADR-0004 (W3C Trace Context) still applies. ADR-0006 (event schema) applies in reduced form: lean v1 reuses its field names where they fit.

Those records keep the status Proposed and are revisited on the triggers below.

## Reasons

- Delivers the features that are needed now in about 88 hours instead of a multi-phase build.
- No new infrastructure or cost: Vercel and Atlas are already in use.
- MongoDB handles the expected single-site volume, including percentiles (`$percentile`).
- A Next.js dashboard matches the team's existing skills and runs on the same host as ingest.

## Consequences

- Phase 2 documents describe a later stage, not the next build.
- Adding a second site or more users later needs a migration (adding an `app` filter and user records); the `app` field is stored from the start to keep that small.
- Free tiers limit storage (512 MB on Atlas M0), so retention may need to be short.

## Risks

- Storage on the free tier may fill quickly on a busy site. Mitigation: measure bytes per document in step L1, shorten retention, sample vitals.
- Queries over large time ranges may become slow. Mitigation: indexes per page, then pre-computed summaries.
- Free hosting plan terms may not allow commercial use. Mitigation: check before production use.

## Revisit when

- a second site or team needs monitoring;
- more than one person needs their own login;
- storage or dashboard speed passes the limits in [Lean v1 §10](../../lean-v1/README.md#10-when-to-revisit).
