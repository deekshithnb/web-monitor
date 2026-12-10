# ADR-0003: Tenant isolation model

- **Status:** Proposed
- **Date:** 2026-12-10

## Context

The product must support multiple organizations and projects (F-TEN). Isolation can be physical (a database per tenant) or logical (shared tables). The first release targets self-hosted, mostly single-organization deployments (AS-02), but SaaS is on the roadmap (OQ-03).

## Decision

- **Shared storage with mandatory tenant columns.**
  - Every telemetry row carries `org_id` and `project_id`. They lead the sort key.
  - Both are set by the server from the authenticated key, never from the payload (SEC-11).
- **All reads go through one tenant-scoped query builder.** The API has no raw-SQL path (SEC-13). An automated cross-tenant test suite is required (NFR-SEC-03).
- **Caches are keyed by tenant** (SEC-14).
- **Physical isolation (a dedicated database per tenant)** remains a later deployment option (TEN-07).

## Consequences

- Efficient storage and simple operations for many small tenants.
- Isolation depends on code correctness, so the test suite and code review are mandatory controls.
- A noisy tenant can affect others. The mitigation is quotas and rate limits (CAP-28/30).
