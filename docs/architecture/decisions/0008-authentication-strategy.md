# ADR-0008: Authentication strategy

- **Decision ID:** ADR-0008
- **Status:** Proposed
- **Date:** 2026-12-10

## Context

Customers need SSO. Self-hosted operators may have no IdP. Telemetry ingestion must be authenticated separately from people (SEC-01…05).

## Problem

How do users and machines authenticate?

## Options considered

1. OIDC only.
2. OIDC + local accounts, with server-side sessions.
3. JWT access tokens in cookies (stateless).
4. A hosted auth service (Auth0, Clerk, Cognito). This creates vendor lock-in and cost, conflicting with P3/P12.
5. Our own OAuth 2.0 authorization server. No current use case.

## Decision

Option 2:

- OIDC authorization code + PKCE per organization, plus optional local accounts (Argon2id + TOTP);
- opaque server-side sessions in PostgreSQL;
- PATs for automation;
- a separate key system for ingestion (`pk_`, `sk_`);
- a development-only sign-in shortcut, refused outside `NODE_ENV=development` on localhost.

Details are in [api §3–4](../../phase-2/api-and-multi-tenant-architecture.md#3-authentication-architecture).

## Reasons

- Works with any IdP (Google, Entra ID, Okta, Keycloak, or a hosted IdP if the customer wants one).
- Sessions revoke immediately.
- No external auth dependency.

## Consequences

- We implement session handling, CSRF protection, password hashing and TOTP. These are well-understood components with mature libraries.

## Risks

- Local password storage is a liability. Mitigation: local accounts can be disabled per instance; Argon2id; login rate limits.

## Revisit when

- Enterprise customers require SAML or SCIM;
- or third-party apps need delegated access (then add OAuth 2.0).
