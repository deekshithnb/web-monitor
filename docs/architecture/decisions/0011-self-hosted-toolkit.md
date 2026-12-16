# ADR-0011: Self-hosted copy per project

- **Decision ID:** ADR-0011
- **Status:** Accepted (project owner direction, 2026-12-16)
- **Date:** 2026-12-16

## Context

Lean v1 ([ADR-0010](0010-lean-v1-scope.md)) monitors one site. Other projects now want the same monitoring. They differ in framework (Next.js, other React apps, Magento, plain HTML) and in who runs them.

## Problem

How do other projects get monitoring: one shared service or their own copy, and how do they connect their site?

## Options considered

1. **One shared dashboard for many projects.** Projects, per-project keys and a project switcher. One deployment to run, but brings back the tenancy work ADR-0010 set aside, and every team's data shares one database and one password.
2. **Own copy per project.** Each project deploys web-monitor with its own MongoDB. No tenancy code; data, access and retention stay with the team that owns the site.
3. **Published npm packages** for browser and server. Typed and versioned, but needs a package registry and release process, and does not help sites without a JavaScript build.

## Decision

Option 2, with connection by **script tag** for the browser and a **copy-in instrumentation kit** for servers, as described in [the toolkit plan](../../toolkit/README.md).

## Consequences

- Every setting a project needs (name, storage limit, retention, keys) is an environment variable; nothing in the code names a specific site.
- Each copy needs its own deployment and database; the deploy guide and Docker files must keep that quick.
- ADR-0003 (tenant isolation) and ADR-0005 (SDK packages) stay set aside.
- Moving to a shared multi-project service later remains possible: documents already carry `app` and `env`.
