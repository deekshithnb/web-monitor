# PH1-03 – Privacy, Security and Consent Requirements

| Field | Value |
| --- | --- |
| Work item | PH1-03 |
| Status | Draft; **legal items need qualified review** |

> **Technical recommendation vs legal requirement.** This document gives engineering requirements that make compliance *possible*. Items marked **⚖ Legal review** depend on law (GDPR, UK GDPR, ePrivacy, CCPA/CPRA, LGPD and others), the customer's role (controller or processor), and contracts. They are not legal advice and must be confirmed by a qualified person before a release that collects production data (OQ-08, OQ-09).

ID scheme:

- `PRV-nn`: privacy
- `SEC-nn`: security
- `DC-nn`: data classes

## 1. Data classification

| Class | ID | Definition | Default handling |
| --- | --- | --- | --- |
| Public | DC-1 | Information already public: SDK version, release name, route template | Collect |
| Technical metadata | DC-2 | Timings, status codes, browser family and major version, OS family, device type, connection type | Collect |
| Potentially sensitive | DC-3 | Data that *may* contain personal or secret values: URL paths and queries, error messages, stack traces, DOM selectors, GraphQL operation names, custom attributes | Collect only after scrubbing; configurable |
| Personal data | DC-4 | Identifies or can single out a person: IP address, account/user ids, email, phone, precise location, persistent device ids | Not stored by default; IP used transiently for country lookup and rate limiting, then discarded |
| Prohibited | DC-5 | Passwords, payment card data (PAN, CVV), authentication tokens, cookies, session tokens, government ids, health data, request/response bodies | Never collected; actively masked if found |

### Field review

| Field | Class | Policy | ID |
| --- | --- | --- | --- |
| Page URL | DC-3 | Path kept after scrubbing. Query string and fragment **removed by default**; an allowlist of query keys can be configured (e.g. `utm_source`). Path segments matching ID and email patterns are masked | PRV-01 |
| Any other URL (API targets, resources, referrer, script sources) | DC-3 | As PRV-01; referrer reduced to **origin only** by default; API URLs reduced to host + path template | PRV-02 |
| IP address | DC-4 | Never stored. Used in memory for rate limiting and country lookup only. Truncation to /24 (IPv4) or /48 (IPv6) before lookup when configured | PRV-03 |
| User-Agent / browser info | DC-2 | Parsed on the server into browser, OS and device type; the raw UA string is **not stored**. Client Hints are not requested | PRV-04 |
| Session and page-view ids | DC-2 (random, rotating) | Random 128-bit ids, rotated after 30 min idle and at most every 24 h; stored in `sessionStorage` only (no cookies, no `localStorage`); never linked to an account id unless the customer opts in (PRV-05b) | PRV-05 |
| User identifiers (customer-provided) | DC-4 | Off by default. If enabled, the SDK **hashes** them with a per-project salt in the browser (HMAC-SHA-256) and the raw value never leaves the page; the docs state this is pseudonymisation, not anonymisation | PRV-05b |
| Request headers | DC-5 / DC-3 | Not collected. Exception: one configured correlation header value (e.g. `x-request-id`), checked against a UUID/hex pattern | PRV-06 |
| Request / response bodies | DC-5 | Never collected. Size only (Content-Length) | PRV-06 |
| GraphQL details | DC-3 | Operation name and type only; **variables and query text are not collected** | PRV-07 |
| Error messages and stack traces | DC-3 | Scrubbed by text rules (§3), length-limited (message 1 KB, stack 8 KB, 50 frames); file URLs reduced per PRV-02 | PRV-08 |
| Manual capture context (`captureError(e, ctx)`) | DC-3 | Passes through the attribute rules (PRV-12) | PRV-09 |
| Breadcrumbs | DC-3 | Navigation (route templates), network (as PRV-02), clicks recorded as **element selector only, never text content or input values**; last 20 | PRV-10 |
| DOM selectors (LCP element, INP target, CLS source) | DC-3 | Generated from tag, stable classes and `data-*` test ids; `id` attributes and classes that look like they contain values (digits, emails) are removed; max 100 characters | PRV-11 |
| Custom events / attributes | DC-3 | Declared schema per project (F-CEV-04); string values scrubbed; max 30 attributes, 256 characters per value; undeclared attributes dropped (strict) or flagged (lenient) | PRV-12 |
| Excluded URLs | — | Configurable exclusion list; matching requests and pages produce **no events at all** (e.g. `/checkout/payment`) | PRV-13 |
| Form inputs | DC-5 | Never read | PRV-14 |

## 2. Data collection policies

| ID | Policy |
| --- | --- |
| PRV-15 | **Minimisation:** each collected field must map to a feature in the [catalogue](product-requirements.md#3-feature-catalogue). The [traceability matrix](phase-1-completion-report.md#traceability-matrix) is the check. |
| PRV-16 | **Defaults are safe:** a project created with default settings collects no DC-4 or DC-5 data. Enabling DC-4 collection (PRV-05b) requires an Admin and is recorded in the audit log (SEC-16). |
| PRV-17 | **Scrub twice:** the SDK scrubs before sending (reduces exposure in transit and in proxies) **and** the ingest service scrubs again before storage, because SDKs can be old, misconfigured or forged. |
| PRV-18 | **Transparency:** the product publishes a field-by-field data inventory that customers can use in their privacy notices. |

## 3. Masking rules

Rules are **data** (project configuration), not code (EXT-06). The SDK receives them at init or from a configuration endpoint; ingest applies the same rule set.

| ID | Rule | Default | Applies to |
| --- | --- | --- | --- |
| MASK-01 | Email addresses → `[email]` | On | All DC-3 strings |
| MASK-02 | Payment-card-like digit runs (13–19 digits, separators allowed) passing a Luhn check → `[card]`; Luhn avoids masking timestamps | On | All DC-3 strings |
| MASK-03 | `Bearer …`, `Basic …`, JWT-shaped strings (`eyJ…`.`…`.`…`) → `[token]` | On | All DC-3 strings |
| MASK-04 | Phone numbers (E.164 and common national formats) → `[phone]` | On | Messages, attributes; not timings |
| MASK-05 | Query parameters: drop all except the allowlist; known sensitive keys (`token`, `password`, `pwd`, `secret`, `key`, `auth`, `session`, `sid`, `code`, `email`) are always dropped, even if allowlisted | On | URLs |
| MASK-06 | Path segments: UUIDs, long hex, numbers ≥ 6 digits → `:id`; emails → `[email]` | On | URLs |
| MASK-07 | Cookie and `Set-Cookie` values; `Authorization` headers | Never collected (PRV-06); rule exists as a safety net | Headers |
| MASK-08 | Customer rules: regex → replacement, scoped to a field set; validated on save (no catastrophic-backtracking patterns, max 50 rules) | — | Configured fields |
| MASK-09 | `beforeSend(event)` hook: may modify or drop an event; runs after built-in masking; exceptions inside it drop the event (fail closed) | — | SDK |

**Acceptance (Phase 2 onward):** a fixture corpus containing each pattern above, plus known false-positive cases (timestamps, order numbers, prices), must produce 0 leaks and fewer than 1% false positives.

## 4. Consent requirements

The SDK does not ship a consent banner and does not read any specific CMP. It exposes a provider-independent interface:

```ts
type ConsentState = "granted" | "denied" | "pending";

interface ConsentAdapter {
  /** Current state for the categories the SDK needs (default: "analytics"). */
  get(): ConsentState;
  /** Called by the integrator's CMP when consent changes during the session. */
  subscribe(listener: (state: ConsentState) => void): () => void;
}
```

| ID | Requirement |
| --- | --- |
| PRV-20 | `consent: "pending"` (default when an adapter is configured): the SDK may initialize but **sends nothing and buffers nothing that contains DC-3 data**. Option `bufferWhilePending` (off by default) keeps at most 50 events in memory and discards them on deny. |
| PRV-21 | `denied`: stop all collectors, clear buffers and `sessionStorage` ids, send nothing. |
| PRV-22 | `granted`: start collectors; vitals measured since page load are still reported, because `web-vitals` uses buffered performance entries. |
| PRV-23 | Change during a session: granted → denied applies PRV-21 immediately; denied → granted starts a **new** session id. |
| PRV-24 | `collection: "disabled"` (kill switch from project configuration or init) overrides everything. |
| PRV-25 | No adapter configured means the customer asserts consent is handled elsewhere. The docs must say clearly that the SDK then collects on load, and the dashboard shows "consent mode: none" for the project. |
| PRV-26 | Ready-made adapters (separate packages, Could): IAB TCF v2.2, Google Consent Mode v2 signals, OneTrust, Cookiebot. |
| PRV-27 | ⚖ Legal review: whether RUM performance data without identifiers can be collected under "strictly necessary" or "legitimate interest" varies by jurisdiction. The product defaults to *requiring* consent when an adapter is configured. |

## 5. Authentication requirements

| ID | Requirement |
| --- | --- |
| SEC-01 | **Browser ingestion** uses a *public* project key (`pk_…`) that only allows writing telemetry for that project. It is not a secret. Protection comes from the origin allowlist (SEC-02), rate limits (SEC-06) and server-side validation. |
| SEC-02 | Ingest checks `Origin` (or `Referer` for beacons) against the project's allowed origins; mismatches get `403` and are counted. The docs state that this stops casual misuse but not a determined attacker with a script (data-poisoning risk R-SEC-03). |
| SEC-03 | **No secret in browser code or configuration.** Secret keys (`sk_…`) are for server SDKs and same-origin proxies only. The SDK refuses to initialize with an `sk_` key and logs an error. |
| SEC-04 | Server ingestion uses a secret project key in an `Authorization: Bearer` header; keys are stored hashed (SHA-256) and compared in constant time; shown once at creation; rotation keeps two active keys for a grace period. |
| SEC-05 | Dashboard and API users authenticate by OIDC (F-INT-02) or local accounts (Argon2id password hashing, mandatory MFA option); sessions are HTTP-only, Secure, SameSite=Lax cookies; 12 h idle timeout. |
| SEC-06 | Rate limits on ingest: per key and per IP (token bucket); per-project quotas (CAP-30); request body ≤ 256 KB compressed, ≤ 1 MB after decompression (protects against compression bombs). |

## 6. Authorization requirements

| ID | Requirement |
| --- | --- |
| SEC-07 | RBAC roles: Owner (billing, delete org), Admin (members, keys, settings, retention), Member (dashboards, alerts, issue workflow), Viewer (read-only). Roles assigned at organization level and optionally narrowed per project. |
| SEC-08 | Data export (F-DSH-12) and raw event access require Member or above; exports are audit-logged. |
| SEC-09 | Management APIs (keys, members, masking, retention) require Admin; every change is audit-logged (SEC-16). |
| SEC-10 | `traceparent` propagation only to origins on an explicit allowlist (F-TRC-02); the default is same-origin only. Prevents leaking trace ids to third parties and CORS failures. |

## 7. Tenant isolation requirements

| ID | Requirement |
| --- | --- |
| SEC-11 | Every telemetry row includes `org_id` and `project_id`, derived **on the server from the key**, never from the payload. |
| SEC-12 | Uploaded source maps are stored per project and release in private storage, never served publicly, and deleted with the release retention. |
| SEC-13 | All read queries go through one query builder that requires a tenant scope; there is no raw SQL path from the API. Covered by automated tests that try cross-tenant access. |
| SEC-14 | Caches are keyed by tenant. Alert notifications contain only the scoped data. |
| SEC-15 | Physical isolation (dedicated database per tenant) is a later deployment option (TEN-07). |

## 8. Retention and deletion requirements

| ID | Data class | Default | Configurable range |
| --- | --- | --- | --- |
| PRV-30 | Raw events | 14 days | 1–90 days |
| PRV-31 | Aggregates (rollups) | 13 months | 1–25 months |
| PRV-32 | Traces / spans | 7 days | 1–30 days |
| PRV-33 | Issues (grouped error metadata, no raw events) | 13 months after last seen | 1–25 months |
| PRV-34 | Alert history | 13 months | 1–25 months |
| PRV-35 | Audit log | 13 months | ≥ 13 months (not shortenable below the default) |
| PRV-36 | Backups | 14 days rolling | 7–35 days; deletion requests reach backups by backup expiry, and this is documented |

| ID | Requirement |
| --- | --- |
| PRV-37 | **Data-subject deletion:** delete by `session_id` or hashed user id (PRV-05b) across raw, spans and breadcrumbs within 30 days (target 72 h). Aggregates hold no identifiers and are not affected. ⚖ Legal review of time limits. |
| PRV-38 | **Tenant deletion:** deleting a project or organization removes configuration immediately and telemetry within 7 days; a deletion report is produced. |
| PRV-39 | **Export:** project data can be exported as NDJSON by an Admin (portability and exit from the product, which avoids vendor lock-in). |
| PRV-40 | **Residency:** a self-hosted deployment is in the operator's chosen region. SaaS needs a region label per organization (TEN-07). ⚖ Legal review for transfers. |

## 9. Other security requirements

| ID | Requirement |
| --- | --- |
| SEC-16 | Audit log of security-relevant actions (login, key create/rotate/revoke, role change, masking/retention change, export, deletion), append-only, retained per PRV-35. |
| SEC-17 | TLS 1.2+ for all external traffic; HSTS on dashboard hosts. Internal traffic encrypted when it crosses hosts. |
| SEC-18 | Encryption at rest for databases, object storage and backups (disk or volume encryption at minimum). |
| SEC-19 | Secrets from environment or secret manager only; never in images or repositories; `.env` files gitignored; `.env.example` holds **placeholders only** (see finding INV-F07 in the [inventory](existing-monitoring-inventory.md)). |
| SEC-20 | Dashboard output-encodes all telemetry values (telemetry is attacker-controlled input); a strict CSP on the dashboard. Prototype evidence: an XSS in the dashboard was found and fixed during prototype work. |
| SEC-21 | Dependency scanning and SBOM for the SDK and services; the SDK has **zero runtime dependencies** apart from `web-vitals`. |
| SEC-22 | Configuration changes are validated server-side (regex safety, origin format, retention ranges). |

## 10. Compliance considerations

| Topic | Engineering position | ⚖ Needs legal confirmation |
| --- | --- | --- |
| GDPR / UK GDPR | Data minimisation, pseudonymous rotating ids, no IP storage, deletion and export tools, processor-friendly design | Lawful basis for RUM; controller/processor roles; DPA template; transfer mechanisms |
| ePrivacy (EU cookie rules) | No cookies or `localStorage`; `sessionStorage` id only after consent when an adapter is used | Whether `sessionStorage` and performance collection fall under the consent requirement in each member state |
| CCPA / CPRA | No sale or sharing of data; deletion tools | "Service provider" contract terms |
| PCI DSS | Payment pages can be excluded (PRV-13); card data masked (MASK-02); no bodies or inputs | Customer's PCI scope if the SDK runs on payment pages |
| Children's data (COPPA etc.) | No identifiers by default | Customer responsibility statement |

## 11. Security risks

| ID | Risk | Likelihood | Impact | Mitigation |
| --- | --- | --- | --- | --- |
| R-SEC-01 | Personal data leaks into stored telemetry through an unknown pattern | Medium | High | Double scrubbing (PRV-17), customer rules, periodic sampling audit, deletion tools |
| R-SEC-02 | XSS in the dashboard through telemetry values | Medium | High | Output encoding, CSP, test corpus with payloads (SEC-20) |
| R-SEC-03 | Data poisoning or flooding with the public key | Medium | Medium | Origin check, rate limits, quotas, anomaly flag on sudden volume |
| R-SEC-04 | Cross-tenant data exposure through the query layer | Low | Critical | SEC-13 mandatory scope builder plus tests |
| R-SEC-05 | Secret keys embedded in frontend bundles by integrators | Medium | High | SEC-03 refusal, docs, `sk_` prefix detection in a CI helper |
| R-SEC-06 | Source maps exposed publicly | Low | Medium | SEC-12 |
| R-SEC-07 | Compression bomb or oversized payloads | Low | Medium | SEC-06 limits |
| R-SEC-08 | Credentials committed to repositories | **Observed** (INV-F07, INV-F08) | High | SEC-19; secret scanning in CI |

## 12. Open privacy decisions

| ID | Question | Owner |
| --- | --- | --- |
| OQ-08 | Controller/processor roles for self-hosted vs SaaS; DPA template | Legal |
| OQ-09 | Is consent required for RUM in the pilot's markets when no identifiers are stored? (pilot currently enables analytics by default outside consent-prompt regions, see the inventory) | Legal + pilot owner |
| OQ-10 | Default for `bufferWhilePending` | Product + legal |
| OQ-11 | Is hashed user id (PRV-05b) needed for the first release at all? | Product |
| OQ-12 | Required residency regions for SaaS | Product + legal |
