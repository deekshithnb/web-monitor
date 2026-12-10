# PH2-05 – API, Authentication and Multi-Tenant Architecture

| Field | Value |
| --- | --- |
| Work item | PH2-05 |
| Status | Proposed |
| Contracts | [platform-api.v1.yaml](contracts/openapi/platform-api.v1.yaml) (management + query, representative endpoints with shared components); [ingest-api.v1.yaml](contracts/openapi/ingest-api.v1.yaml) |
| Phase 1 inputs | F-TEN-*, TEN-01…07, SEC-01…22, PRV-37…40, EXT-05/07, NFR-MNT-02, NFR-SEC-03, ADR-0003 |

## 1. API catalogue

There are two API surfaces on two hosts:

- **Ingest API** at `ingest.<domain>`: described in [ingestion §1](ingestion-and-processing-architecture.md#1-ingestion-api).
- **Platform API** at `app.<domain>/api/v1`: used by the dashboard and by automation.

Resource hierarchy (URL nesting follows the tenant hierarchy, so the authorization scope can be read from the path):

```text
/api/v1/orgs/{orgSlug}
        /projects/{projectSlug}
                /applications, /environments, /keys, /settings, /members
                /query/*, /issues, /alerts/*
```

Legend for the "Min role" column:

- **D** = Developer
- **V** = Viewer
- "self" = the signed-in user

| Category | Method + path | Purpose | Min role |
| --- | --- | --- | --- |
| Auth | `GET /auth/login`, `GET /auth/callback`, `POST /auth/logout`, `POST /auth/local/login` | Session handling (not under `/api/v1`) | — |
| Me | `GET /api/v1/me` | Current user, memberships | self |
| Organizations | `POST /api/v1/orgs` | Create organization (self-service only in SaaS mode; otherwise instance admin) | instance admin / anyone (SaaS) |
| | `GET /api/v1/orgs/{org}` · `PATCH …` | Retrieve / update | V / Admin |
| | `GET /api/v1/orgs/{org}/members` · `POST …/invitations` · `PATCH …/members/{userId}` · `DELETE …/members/{userId}` | Members and invitations | V / Admin |
| | `GET`/`PUT /api/v1/orgs/{org}/settings` | Org settings (SSO connection, default retention, region label) | Admin |
| | `GET /api/v1/orgs/{org}/audit-log` | Audit trail | Admin |
| | `DELETE /api/v1/orgs/{org}` | Tenant deletion (PRV-38); requires a confirmation token | Owner |
| Projects | `POST /api/v1/orgs/{org}/projects` · `GET …/projects` · `GET`/`PATCH`/`DELETE …/projects/{project}` | CRUD | Admin / V |
| | `GET`/`PUT …/projects/{project}/settings` | Project settings (origins, sampling, masking, exclusions, attribute schema, retention, auto-create) | V / Admin |
| | `GET …/projects/{project}/sdk-config` | Effective SDK configuration preview (same document as the ingest `/v1/sdk-config`) | V |
| Applications | `POST`/`GET …/projects/{project}/applications` · `PATCH`/`DELETE …/{app}` | — | Admin / V |
| Environments | `POST`/`GET …/projects/{project}/environments` · `PATCH`/`DELETE …/{env}` | — | Admin / V |
| Keys | `POST …/projects/{project}/keys` (public or secret) · `GET …/keys` · `POST …/keys/{keyId}/rotate` · `DELETE …/keys/{keyId}` (revoke) | Credential lifecycle | Admin |
| | `POST /api/v1/me/tokens` · `DELETE /api/v1/me/tokens/{id}` | Personal access tokens (`pat_`) | self |
| Ingestion helpers | `POST …/projects/{project}/keys/{keyId}/verify` | Validate an ingestion credential and show its scopes (no telemetry) | D |
| | `GET …/projects/{project}/usage?from&to` | Accepted/rejected counts, quota | V |
| Query | `GET …/query/overview` | Health score, key figures | V |
| | `GET …/query/vitals/timeseries` · `GET …/query/vitals/breakdown` | Web Vitals | V |
| | `GET …/query/http/operations` · `GET …/query/http/timeseries` · `GET …/query/http/requests` (raw list) | API performance | V |
| | `GET …/query/page-views/top` · `GET …/query/page-views/timeseries` | Page analytics | V |
| | `GET …/query/custom-metrics/timeseries` · `GET …/query/custom-events/top` | Custom data | V |
| | `GET …/query/traces?filters` · `GET …/query/traces/{traceId}` | Traces | V |
| | `GET …/query/stats` | Aggregated statistics by dimension (generic, bounded) | V |
| Issues | `GET …/issues` · `GET …/issues/{issueId}` · `GET …/issues/{issueId}/events` · `PATCH …/issues/{issueId}` (status, assignee) | Error exploration and workflow | V / D |
| Releases | `GET …/releases` · `GET …/releases/{version}/sourcemaps` · `DELETE …/releases/{version}/sourcemaps` | — | V / Admin |
| Data | `POST …/projects/{project}/exports` · `GET …/exports/{id}` · `POST …/deletion-requests` | Export (PRV-39), data-subject deletion (PRV-37) | Admin |
| Alerts (contract now, behaviour in the alerting phase) | `POST`/`GET …/alerts/rules` · `PATCH`/`DELETE …/alerts/rules/{id}` · `GET …/alerts/history` | — | D / V |
| Preferences | `GET`/`PUT …/projects/{project}/preferences` | Saved filters and layout per user | self |

All `…` paths start with `/api/v1/orgs/{org}`.

## 2. API conventions

| Topic | Convention |
| --- | --- |
| Versioning | Major version in the path (`/api/v1`). Additive changes do not bump it. Breaking changes mean `/api/v2`, with v1 supported ≥ 12 months (NFR-MNT-02). `Deprecation` and `Sunset` headers on deprecated endpoints |
| Identifiers in URLs | Slugs for organizations, projects, applications and environments (readable, stable unless renamed; a rename keeps a redirect alias for 90 days); UUIDs for keys, issues, rules, exports |
| Media type | `application/json; charset=utf-8`. Field names in `camelCase` for the Platform API (JavaScript clients), unlike the snake_case ingest wire format, which stays compact and close to storage |
| Time | ISO 8601 UTC strings (`2026-12-10T09:30:00Z`) in requests and responses; `from`/`to` query parameters also accept relative values (`now-7d`). Buckets are reported as ISO start times |
| Status codes | `200` read/update, `201` create (+ `Location`), `202` async jobs (exports, deletions), `204` delete, `400` malformed, `401` unauthenticated, `403` forbidden, `404` not found **or not visible to the caller** (no tenant existence leaks), `409` conflict (slug taken, stale `If-Match`), `422` validation / range too large, `429` rate limited, `500`/`503` |
| Errors | RFC 9457 `application/problem+json`, with `errors[]` for field validation: `{ "type", "title", "status", "detail", "requestId", "errors": [{ "path": "/settings/sampling/sessions", "code": "maximum", "message": "must be ≤ 1" }] }` |
| Pagination | Cursor based: `?limit=50&cursor=…` → `{ "items": [...], "nextCursor": "…" \| null }`; `limit` ≤ 100 (NFR-DSH-03) |
| Filtering | Explicit query parameters per endpoint (`env`, `app`, `release`, `route`, `device`, `browser`, `country`, `from`, `to`); repeated parameters for multiple values (`env=production&env=staging`). No generic filter language in v1 |
| Sorting | `?sort=-p75` (field, `-` for descending), from an endpoint-specific allowlist |
| Concurrency | `ETag` on settings and rules; `If-Match` required on `PUT`/`PATCH` of settings (lost-update protection) |
| Idempotency | `Idempotency-Key` header accepted on `POST` creates (stored 24 h per user and key); safe retries for automation |
| Rate limiting | Per session/token: 20 req/s, burst 60; query endpoints 5 concurrent per user; headers `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset` |
| Backward compatibility | Response objects may gain fields; clients must ignore unknown fields; enums may gain values (documented as open enums) |

### 2.1 Example contracts

**Create a public key**

```http
POST /api/v1/orgs/acme/projects/storefront/keys
Content-Type: application/json
X-CSRF-Token: 2f6…
Idempotency-Key: 7b0c…

{ "type": "public", "name": "web prod", "allowedOrigins": ["https://www.example.com"], "environments": ["production"] }
```

```http
HTTP/1.1 201 Created
Location: /api/v1/orgs/acme/projects/storefront/keys/01938f30-…

{ "id": "01938f30-…", "type": "public", "name": "web prod", "key": "pk_live_8f3KqZ2mR7tW9xLp4vNc6bYh",
  "prefix": "pk_live_8f3K", "allowedOrigins": ["https://www.example.com"], "environments": ["production"],
  "scopes": ["ingest:events", "config:read"], "createdAt": "2026-12-10T09:30:00Z" }
```

A **secret** key returns its full value only in this response (`"secretShownOnce": true`). Afterwards only the prefix is retrievable.

**Vitals time series**

```http
GET /api/v1/orgs/acme/projects/storefront/query/vitals/timeseries?metric=LCP&env=production&from=now-7d&to=now&bucket=1h&route=/product/[slug]
```

```json
{
  "metric": "LCP", "unit": "ms", "bucket": "1h", "source": "vitals_1h", "approximate": true,
  "thresholds": { "good": 2500, "poor": 4000 },
  "series": [
    { "t": "2026-12-03T10:00:00Z", "p50": 1710.2, "p75": 2380.5, "p95": 4120.0, "count": 1840,
      "good": 0.78, "needsImprovement": 0.15, "poor": 0.07 }
  ]
}
```

**Update project settings (optimistic concurrency)**

```http
PUT /api/v1/orgs/acme/projects/storefront/settings
If-Match: "v12"

{ "sampling": { "sessions": 0.5, "httpSuccess": 0.25 }, "privacy": { "excludeUrls": ["^/checkout/payment"] }, "retention": { "rawDays": 14, "aggregateMonths": 13, "spanDays": 7 } }
```

→ `200` with `ETag: "v13"`. A stale `If-Match` returns `409`. A value out of range (e.g. `rawDays: 400`) returns `422` with `errors[]`.

## 3. Authentication architecture

| Option | Use | Decision |
| --- | --- | --- |
| **OIDC (authorization code + PKCE)** against an external IdP (Google Workspace, Entra ID, Okta, Keycloak, Auth0, …) | Dashboard sign-in for organizations with SSO | **Yes**: primary for production (F-INT-02) |
| OAuth 2.0 bearer tokens issued by *our* authorization server | Third-party apps acting for users | **No in v1**: no use case yet. PATs cover automation |
| **Server-side sessions** (opaque id cookie, state in PostgreSQL) | After OIDC or local login | **Yes**. Chosen over JWT-in-cookie because sessions are revocable immediately and need no key management |
| **Local accounts** (email + Argon2id password + optional TOTP) | Self-hosted without an IdP; local development | **Yes**; can be disabled per instance (`OBS_AUTH_LOCAL=false`) |
| Local development shortcut | `OBS_AUTH_DEV_USER=dev@example.local` creates and signs in a dev owner **only** when `NODE_ENV=development` and the server binds to localhost; the server refuses to start with it in any other mode | **Yes** (development only) |
| SAML | Enterprise SSO | **Later**. Most IdPs offer OIDC; SAML can be added as another connection type |

**Session details:**

- Cookie `obs_session`: `HttpOnly; Secure; SameSite=Lax; Path=/`. The value is a 256-bit random id, stored hashed.
- Lifetime: 12 h idle timeout, 7 days absolute (SEC-05).
- The session id rotates on login and on privilege change.
- Sign-out deletes the session row.

**Ingestion authentication is completely separate:** it uses keys, never sessions or cookies (§4).

## 4. API credentials

| Type | Prefix | Where used | Secret? | Grants | Storage | Rotation / revocation |
| --- | --- | --- | --- | --- | --- | --- |
| Public browser key | `pk_live_` / `pk_test_` | Browser SDK, `sdk-config` | **No** (visible in page source) | `ingest:events` + `config:read` for **one project**, optionally limited to environments; only from allowed origins | Prefix + SHA-256 hash (it is not secret, but stays uniform with the other types) | Create a new key, deploy, revoke the old one. Revocation is effective ≤ 60 s (cache TTL) |
| Restricted ingestion key | `sk_live_` | Server SDKs, same-origin proxies, OTLP exporters, CI source-map upload | **Yes** | Chosen subset of `ingest:events`, `ingest:traces`, `sourcemaps:write` for one project (+ optional environment limit) | Prefix + SHA-256 hash; shown once | `rotate` creates a successor; both are valid for a grace period (default 7 days, max 30), then the old one auto-revokes |
| Personal access token | `pat_` | Automation against the Platform API | **Yes** | The user's own permissions, optionally narrowed to scopes (`read`, `write`, `admin`) and one organization; expiry ≤ 1 year | Prefix + SHA-256 hash; shown once | Delete; expires |
| Administrative credentials | — | — | — | There is **no** separate admin key type. Administrative actions require a user session or a PAT of an Owner/Admin, so every action is attributable in the audit log | — | — |

**Key format:** `<prefix><base62 random>`.

- Public keys have 128 bits of entropy (it only has to be unguessable).
- Secret keys and PATs have 192 bits.
- The format is easy for secret scanners to detect, and a checksum suffix (CRC32, base62) lets scanners reject random matches.

**Rules:**

- Keys are compared in constant time against the stored hash.
- `pk_` is never accepted for anything but `ingest:events` and `config:read`.
- `sk_` is refused by the browser SDK (SEC-03) and never accepted by the Platform API.
- `pat_` is never accepted by ingest.

## 5. Authorization model

**Roles** (organization level, optionally narrowed per project). "Developer" is Phase 1's "Member" (P1R-04).

| Permission | Owner | Admin | Developer | Viewer |
| --- | :-: | :-: | :-: | :-: |
| `org:read` | ✓ | ✓ | ✓ | ✓ |
| `org:update`, `members:manage`, `sso:manage`, `audit:read` | ✓ | ✓ | | |
| `org:delete`, `owner:transfer`, `billing:manage` | ✓ | | | |
| `project:create`, `project:delete` | ✓ | ✓ | | |
| `project:read`, `telemetry:read` | ✓ | ✓ | ✓ | ✓ |
| `project:settings:write`, `keys:manage`, `retention:write`, `data:export`, `data:delete` | ✓ | ✓ | | |
| `issues:write`, `alerts:write`, `releases:read` | ✓ | ✓ | ✓ | |
| `alerts:read`, `issues:read` | ✓ | ✓ | ✓ | ✓ |

**Policy engine:**

- A single pure function `authorize(principal, permission, resource) → allow | deny`.
- `principal` = user (with memberships) or PAT (user permissions ∩ token scopes).
- Resource scope comes from the URL (org slug → `org_id`, project slug → `project_id`) after a **membership-checked lookup**.
- Project-level narrowing: if `project_members` has an entry for (project, user), that role applies to the project instead of the organization role, but it can never exceed the organization role.
- The permission → role map is data (a constant table), so adding roles or permissions needs no code changes elsewhere (extensible policies).

## 6. Multi-tenant architecture

| Concern | Design |
| --- | --- |
| Organization ownership | ≥ 1 Owner at all times (the last Owner cannot leave or be demoted) |
| Membership | `memberships(org_id, user_id, role)`; invitations by email with an expiring token; SSO domains can auto-join as Viewer (setting) |
| Project ownership | A project belongs to exactly one organization; it cannot be moved in v1 |
| Environment isolation | Environments separate data inside a project (filterable, separate keys possible via `environment_ids`). They are **not** a security boundary for users: anyone who can read the project can read all its environments. Projects are the user-facing isolation unit (OD-10 if per-environment access is needed) |
| Credential scope | Every key belongs to one project (PATs: one user, optionally one organization) |
| Data access boundary | `TenantScope { orgId, projectIds[] }` built by the policy engine; required by every repository and query call (data §10) |
| Tenant-specific configuration | `organizations.settings` (SSO, defaults, region label) → inherited defaults → `project_settings` (overrides); effective config computed by one function, versioned |
| Instance administration | Self-hosted operators get an `instance_admin` flag (config file / environment variable), separate from tenant roles, for creating organizations and viewing instance health. It has **no** implicit telemetry access; reading data requires membership |

## 7. Security architecture

| Area | Design |
| --- | --- |
| Authentication | §3, §4 |
| Authorization | §5; deny by default; `404` for resources outside the caller's scope |
| Tenant isolation | ADR-0003; scoped repositories and query builders; cross-tenant test suite (NFR-SEC-03); optional PostgreSQL RLS (OD-06) and ClickHouse row policy (OD-07) as defence in depth |
| Request validation | Fastify JSON Schema for every route (body, query, params); size limits; settings documents validated against their JSON Schema; regexes in masking rules checked for catastrophic backtracking (the `safe-regex2`-style check, SEC-22) and executed with a time budget |
| CSRF | Dashboard requests use the session cookie with `SameSite=Lax` **and** a synchronizer token (`X-CSRF-Token` header from `GET /api/v1/me`) on all state-changing methods; `Origin` header check on unsafe methods. PAT requests (no cookie) are exempt |
| CORS | Platform API: no CORS (dashboard served same-origin); PAT automation is server-to-server. Ingest: §1.5 of the ingestion doc |
| Security headers (dashboard) | Strict CSP (`default-src 'self'`; no inline scripts; `connect-src 'self'`), `frame-ancestors 'none'`, HSTS, `Referrer-Policy: same-origin`, `X-Content-Type-Options: nosniff` |
| Output encoding | The dashboard renders telemetry as text only (React escaping; no `dangerouslySetInnerHTML`); a lint rule bans it in the dashboard package (SEC-20) |
| Secret management | Secrets only from environment variables or files mounted by a secret manager (`OBS_*_FILE` convention); IdP client secrets referenced, not stored in PostgreSQL in plain text (encrypted with an instance key, `OBS_ENCRYPTION_KEY`, AES-256-GCM) |
| Encryption | TLS 1.2+ at the edge (SEC-17); database and blob disks encrypted at rest (SEC-18); TOTP secrets and IdP secrets encrypted at the application level |
| Audit logging | SEC-16 actions written in the same transaction as the change; append-only table; exportable |
| Abuse prevention | Ingest rate limits, quotas, origin checks, payload limits (ingestion doc); login rate limit (5 failures per 15 min per account + IP) with exponential delay; invitation and token creation rate limits |

### 7.1 Threat model (STRIDE, basic)

**Assets:**

| ID | Asset |
| --- | --- |
| A1 | Telemetry data (may contain residual personal data) |
| A2 | Secret keys and PATs |
| A3 | User accounts and sessions |
| A4 | Tenant configuration (masking rules) |
| A5 | Platform availability |
| A6 | Source maps (customer source code) |

**Trust boundaries:**

| ID | Boundary |
| --- | --- |
| TB1 | Internet ↔ ingest |
| TB2 | Internet ↔ dashboard/API |
| TB3 | Platform ↔ databases |
| TB4 | Platform ↔ IdP |
| TB5 | Customer server ↔ ingest (secret keys) |

| # | Threat (STRIDE) | Surface | Asset | Mitigation | Residual risk |
| --- | --- | --- | --- | --- | --- |
| TH-01 | **S**poofing: forged telemetry with a public key from a script | TB1 | A1 | Origin check (bypassable outside browsers), rate limits, quotas, anomaly flag on sudden volume, data poisoning documented | Medium. Inherent to browser RUM (R-SEC-03) |
| TH-02 | **T**ampering: payload claims another tenant | TB1 | A1 | Tenant only from the credential; payload ids stripped (SEC-11) | Low |
| TH-03 | **I**nformation disclosure: cross-tenant reads | TB2 | A1 | Scoped query builder, `404` for foreign resources, tests, optional row policies | Low |
| TH-04 | **I**nformation disclosure: personal data stored | TB1 | A1 | Double scrubbing, exclusions, sampling audits, deletion tools | Medium (R-SEC-01) |
| TH-05 | **E**levation: role escalation through the API | TB2 | A3 | Single policy function, cannot grant above own role, audit | Low |
| TH-06 | **S**poofing: session theft | TB2 | A3 | HttpOnly/Secure cookies, rotation, short idle timeout, CSP against XSS | Low |
| TH-07 | Stored **XSS** through telemetry values in the dashboard | TB2 | A3 | Text-only rendering, CSP, XSS corpus tests (SEC-20) | Low |
| TH-08 | **D**oS: flood or compression bomb at ingest | TB1 | A5 | Limits, streaming decompression cap, 429/503 backpressure, per-IP buckets | Medium (volumetric DoS needs edge protection: CDN/WAF, an operator choice) |
| TH-09 | **R**epudiation: admin denies changing retention or deleting data | TB2 | A4 | Audit log in the same transaction; append-only | Low |
| TH-10 | Secret key leaked in a frontend bundle | TB5 | A2 | SDK refuses `sk_`; prefixes + checksums for secret scanning; CI helper; quick rotation | Medium (R-SEC-05) |
| TH-11 | ReDoS through customer masking rules | TB2 | A5 | Regex safety check, execution time budget, max 50 rules | Low |
| TH-12 | Source maps leaked | TB2 | A6 | Private blobs, never served, deleted with the release (SEC-12) | Low |
| TH-13 | SSRF through configurable URLs (webhooks later, OIDC issuer) | TB4 | A5 | Allowlist of schemes, block private IP ranges for outbound calls, fetch timeouts | Low |
| TH-14 | Weak pseudonymisation of hashed user ids (the salt is delivered to the browser, so dictionary attacks on emails are possible) | TB1 | A1 | Off by default (OQ-11); docs warn it is pseudonymisation; alternative of server-side hashing with a secret salt (needs the raw id in transit) (OD-09) | Medium if enabled |

## 8. API versioning summary

| Surface | Version carrier | Compatibility window |
| --- | --- | --- |
| Ingest wire format | `schema` field (major.minor) | Current + previous major (≥ 12 months) |
| Ingest HTTP API | Path `/v1/…` | ≥ 12 months after v2 |
| Platform API | Path `/api/v1/…` | ≥ 12 months after v2; `Deprecation`/`Sunset` headers |
| OTLP | Follows the OTLP spec version | Per OTLP stability guarantees |
| SDK packages | semver (lockstep majors) | Previous major supported 12 months |
