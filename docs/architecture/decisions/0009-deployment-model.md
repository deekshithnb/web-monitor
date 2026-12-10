# ADR-0009: Deployment model

- **Decision ID:** ADR-0009
- **Status:** Proposed
- **Date:** 2026-12-10

## Context

Local development comes first (P4). It must stay cloud agnostic (P3) and run on one server for small and medium customers, with a path to HA and SaaS.

## Problem

How is the product packaged and deployed?

## Options considered

1. **One Docker image with roles + Compose** (local and single server), with container platforms for HA.
2. **Kubernetes/Helm from the start.**
3. **Serverless functions.** The prototype's experience on Vercel showed that instances do not share memory. A stateful spool and long-lived pools do not fit.
4. **Native packages / systemd only.**

## Decision

Option 1. The deployment models are M1–M5 in [deployment §2](../../phase-2/deployment-and-validation-strategy.md#2-docker-strategy-and-deployment-models). Caddy provides TLS on a single server. Migrations run as an explicit job.

A Helm chart is produced when an HA customer needs it (M3/M4).

## Reasons

- Reproducible.
- Smallest operational surface.
- The same artifact serves every model.

## Consequences

- Manual HA setup until a chart exists.
- Operators need Docker.

## Risks

- Customers that mandate Kubernetes on day one. Mitigation: the image is Kubernetes-ready (stateless roles, health endpoints, `_FILE` secrets), so a chart is small work.

## Revisit when

- The first M3/M4 deployment;
- or more than 2 customers ask for Kubernetes manifests.
