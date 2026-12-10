# PH1-05 – Existing Monitoring and Technology Landscape

| Field | Value |
| --- | --- |
| Work item | PH1-05 |
| Status | Complete for the two repositories available |
| Method | Read-only inspection. No code, dependencies or monitoring tools were changed or removed. |
| Inspected on | 2026-12-10 |

Two repositories were available:

| Repo | Path | Role |
| --- | --- | --- |
| **R1, this repository (`web-monitor`)** | — | An **existing observability prototype**. It becomes the seed of the product, not the product's final shape. |
| **R2, pilot application** | `elementvape-headless-frontend` | A Next.js e-commerce storefront and the first integration target. It is **one customer of the product**, not its boundary. |

> **Evidence note:** R2's checkout was on branch `googe-review` when inspected. The monitoring work from the prototype integration lives on branch `EV-OBS-01-monitoring`. Findings marked **[OBS]** were read from that branch with `git show`, and unmarked findings describe `googe-review`. The two branches differ in 222 files.

## 1. Repository and technology overview

### R1, web-monitor prototype

| Item | Finding | Evidence |
| --- | --- | --- |
| Type | Prototype: browser script, Node HTTP server, single-page dashboard | `src/monitor.ts`, `server.mjs`, `lib/*.mjs` |
| Languages | TypeScript (browser SDK), JavaScript ESM (server) | `package.json` (`"type": "module"`) |
| Runtime deps | `web-vitals` 6.2.3, `mongodb` 6.22.0 | `node_modules/*/package.json` |
| Build | `tsup`, single IIFE bundle, `web-vitals` bundled | `tsup.config.ts` |
| Bundle size | 19,250 B minified / **7,212 B gzip** | `dist/monitor.global.js`, measured |
| Storage | In-memory (last 10,000 events) or MongoDB with TTL index | `lib/store.mjs` |
| Security | Shared ingest key, Basic-auth dashboard, server-side scrubbing, HTML escaping | `server.mjs`, `lib/scrub.mjs`, `lib/dashboard.mjs` |
| Tenancy | Single tenant; `appId`/`env` labels only | `server.mjs` |
| Deployments seen | Vercel (`web-monitor-iota.vercel.app`); an earlier Netlify config was removed from the working tree | Git history (`df9d3c3` added `netlify.toml`) |
| Tests | None in R1 | — |
| Git state | `main`, in sync with `origin/main`; uncommitted change in `.env.example` (see INV-F07) | `git status` |

### R2, pilot application

| Item | Finding | Evidence |
| --- | --- | --- |
| Framework | Next.js ^16.5.1, React 19.2.1, App Router only, `cacheComponents: true` | `package.json:40-44`, `next.config.ts` |
| Data | Apollo Client ^4.0.11 (+ Next.js integration), Redux Toolkit ^2.11.2 | `package.json:18,27` |
| Layouts | No `app/layout.tsx`; two root layouts in route groups: `app/(storefront)/layout.tsx`, `app/(secure)/layout.tsx`; both render `CachedLayoutShell`, which renders `<GlobalScripts />` | `components/AppLayout/CachedLayoutShell.tsx:42` |
| Hosting | AWS Amplify; `npm ci`; `next build --webpack`; post-build bundle secret check | `amplify.yml`, `scripts/check-bundle-secrets.mjs` |
| Logging | No logger utility; about 276 raw `console.*` calls; production strips console except `error`/`warn` | `next.config.ts` `compiler.removeConsole` |

## 2. Existing monitoring integrations

| ID | Integration | Repo | Status | Evidence |
| --- | --- | --- | --- | --- |
| INV-01 | **Grafana Faro** (`@grafana/faro-web-sdk` ^2.12.0, `faro-web-tracing`, `faro-instrumentation-replay`) | R2 | **Disabled.** `components/FrontendObservability.tsx` exists (web instrumentations, tracing, **session replay**), gated on `useAllowsAnalytics()` and `NEXT_PUBLIC_FARO_URL`, but rendered nowhere. Environment `"production"` and version `"0.1.0"` are hard-coded | `FrontendObservability.tsx:10-45`; [OBS] `GlobalScripts/index.tsx:62` commented out |
| INV-02 | **New Relic Browser** | R2 | **Dormant.** `public/js/newrelic.js` (~65 KB) is publicly served but loaded by nothing | No `<Script>` or `NREUM` reference |
| INV-03 | **OpenTelemetry** | R2 | **Not implemented.** `.env.otel.example` (untracked) lists `OTEL_*` and Faro variables, but no code reads them; no `@opentelemetry/*` packages | `.env.otel.example` |
| INV-04 | **web-monitor prototype integration** [OBS] | R2 | **Implemented on a branch only:** `instrumentation.ts` (`register`, `onRequestError`), `lib/observability/webMonitor.ts` (+ tests), `app/api/web-monitor/ingest/route.ts` (same-origin forwarder), `GlobalScripts` `<Script id="web-monitor">` after analytics consent, upstream timing in `lib/magento/magentoFetch.ts` and `lib/apollo/server.ts` | [OBS] files listed |
| INV-05 | Web Vitals | R2 | None outside INV-04; `web-vitals` not installed; `useReportWebVitals` not used | `package.json` |
| INV-06 | Error monitoring | R2 | None outside INV-04; client Apollo `errorLink` sends Redux notifications only | `lib/apollo/client.ts` |
| INV-07 | API monitoring | R2 | `fetchUpstreamJson` has a timeout (`MAGENTO_TIMEOUT_MS`), a per-host circuit breaker and typed `UpstreamFetchError`, but no metrics outside INV-04 | `lib/magento/magentoFetch.ts:142` |
| INV-08 | Analytics | R2 | GTM (consent defaults) and GA4 fallback (analytics consent); Adobe storefront events SDK + collector (marketing consent); Yotpo, Signifyd (checkout), Sezzle, Authorize.net Accept.js, Formcrafts, Slick, Klevu (dynamic import), Firebase messaging | `GlobalScripts/index.tsx`, component paths listed in §5 |

## 3. Existing packages

| Package | Repo | Version | Monitoring role | Product relevance |
| --- | --- | --- | --- | --- |
| `@grafana/faro-web-sdk` / `-web-tracing` / `-instrumentation-replay` | R2 | ^2.12.x | Unused | Decommission candidate (INV-D1) |
| `web-vitals` | R1 | 6.2.3 | Core of prototype vitals | **Reuse** in the product SDK |
| `mongodb` | R1 | 6.22.0 | Prototype storage | Replace per [technology evaluation](../architecture/technology-evaluation.md); keep only until Phase 2 storage lands |
| `tsup` | R1 | ^8.5 | SDK build | Reusable |

## 4. Duplicate functionality and initialization

| ID | Finding |
| --- | --- |
| INV-DUP-1 | Three overlapping monitoring approaches exist in R2: Faro (disabled), New Relic (dormant) and web-monitor (branch). Only one should remain. |
| INV-DUP-2 | `GlobalScripts` is mounted once per document (one root layout per request). Moving between `(storefront)` and `(secure)` is a full page load, which re-runs scripts. This is expected, not a duplicate. |
| INV-DUP-3 | [OBS] `components/AppLayout/RootLayoutShell.tsx:52` also renders `GlobalScripts` but is not imported anywhere. If it is ever wired in next to `CachedLayoutShell`, every script mounts twice. This is a latent risk. The prototype SDK guards against double start (`__WEB_MONITOR_LOADED__`), and the product requires idempotent init (INTG-05). |
| INV-DUP-4 | The ticket that started this work reported Faro "mounted twice". On current code it is mounted 0 times. That earlier state is the reason for INTG-05. |

## 5. Configuration dependencies

Variable **names only**; no values were copied.

| Group | Variables | Where |
| --- | --- | --- |
| web-monitor [OBS] | `WEB_MONITOR_URL`, `WEB_MONITOR_KEY` (server-only); `NEXT_PUBLIC_WEB_MONITOR_APP_ID`, `NEXT_PUBLIC_WEB_MONITOR_ENV`, `NEXT_PUBLIC_WEB_MONITOR_RELEASE` (falls back to `AWS_COMMIT_ID`) | `.env`, `.env.local`, `next.config.ts` [OBS] |
| Faro | `NEXT_PUBLIC_FARO_URL`, `NEXT_PUBLIC_FARO_APP_NAME` (+ `NEXT_PUBLIC_FARO_ENVIRONMENT`, `NEXT_PUBLIC_FARO_SAMPLE_RATE` in the OTel example) | `.env`, `.env.local`, `.env.otel.example` |
| OpenTelemetry (unused) | `OTEL_ENABLED`, `OTEL_EXPORTER_OTLP_*`, `OTEL_SERVICE_NAME`, `OTEL_RESOURCE_ATTRIBUTES`, `NEXT_PUBLIC_OTEL_*` | `.env.otel.example` |
| Analytics | `NEXT_PUBLIC_GTM_ID`, `NEXT_PUBLIC_GA_MEASUREMENT_ID`, `NEXT_PUBLIC_ADOBE_URL`, `NEXT_PUBLIC_KLEVU_*`, `NEXT_PUBLIC_YOTPO_*` | `.env` |
| Amplify build | `amplify.yml:17` writes only `MAGENTO_X_API_KEY`, `LEGACY_BULKDATA_KEY`, `MAGENTO_PROXY_KEY`, `CLIENT_IP_SOURCE_HEADER`, `CLIENT_IP_DEBUG` into `.env.production` | `amplify.yml` |

**INV-F01:** server-only variables such as `WEB_MONITOR_URL` and `WEB_MONITOR_KEY` are **not** passed through `amplify.yml`. On Amplify, the SSR runtime would not see them, so server monitoring would silently stay off. Integration docs for Amplify-like platforms must cover this (NFR-SRV-03, OQ-14).

## 6. CSP requirements (R2 `proxy.ts`)

| Item | Finding |
| --- | --- |
| Nonce handling | Per-request nonce only for `/account`, `/checkout`, `/shoppingcart`, `/login`, `/customer`, `/forget-password` (`proxy.ts:15-28, 93-94`); all other routes use `'unsafe-inline'` so prerendered HTML can be cached; nonce passed as `x-nonce` (`:253`) |
| Monitoring domains still allowed | `js-agent.newrelic.com`, `bam.nr-data.net` (script-src `:113-114`, connect-src `:177-178`); `faro-collector-prod-us-east-3.grafana.net` (connect-src `:212`) — all for **inactive** tools |
| web-monitor [OBS] | `https://web-monitor-iota.vercel.app/monitor.js` (script-src `:119`) and `/ingest` (connect-src `:200`). These are **not needed** when the same-origin proxy is used (the proxy only needs `'self'`) |
| Matcher | Excludes `api`, `_next/*`, `js/`, `assets/` and others, plus RSC/prefetch requests (`:283-298`). The `/api/web-monitor/*` proxy routes are therefore not touched by the CSP middleware |

Product implications:

- The SDK must run under a strict CSP, with no `eval` and no injected inline scripts (INTG-04).
- It must accept a nonce.
- The documented CSP footprint is `'self'` when proxied, or one `script-src` and one `connect-src` entry otherwise.

## 7. Potential reusable components

| ID | Component | From | Reuse decision |
| --- | --- | --- | --- |
| INV-R1 | Collectors for vitals (with attribution), errors, fetch/XHR (all input forms), SPA navigation, `sendBeacon` text/plain transport, double-start guard | R1 `src/monitor.ts` | **Reuse the logic**, restructured into the plugin model (EXT-01) |
| INV-R2 | Scrubbing rules (query removal, email, Luhn-checked cards, tokens) | R1 `lib/scrub.mjs` | **Reuse**; extend to MASK-04…08 |
| INV-R3 | p75, thresholds, health score, suggestions | R1 `lib/summary.mjs` | Reuse the formulas; move the computation to the query layer and aggregates |
| INV-R4 | Node server client (queue, background flush, build-phase off, `performance.now()` timing safe with `cacheComponents`) and its tests | R2 [OBS] `lib/observability/webMonitor.ts` | **Reuse** as the basis of the server SDK (F-SDK-06) |
| INV-R5 | `instrumentation.ts` pattern (`onRequestError` with Next.js control-flow digests ignored) | R2 [OBS] | Reuse in the Next.js integration package |
| INV-R6 | Same-origin proxy (rewrite for the script, route handler adding the server key) | R2 [OBS] | Reuse as the documented recipe (F-SDK-08) |
| INV-R7 | GraphQL operation-name extraction and upstream timing wrapper | R2 [OBS] `magentoFetch.ts`, `apollo/server.ts` | Reuse in the Apollo integration |
| INV-R8 | Consent signal (`useAllowsAnalytics`, `ev:cookie-consent-changed` event, `localStorage` record) | R2 `lib/consent/*` | **Do not reuse in the product.** Wrap it with the generic `ConsentAdapter` in the pilot only |
| INV-R9 | Dashboard HTML | R1 `lib/dashboard.mjs` | Prototype only; replace in the dashboard phase |

## 8. Potential decommission candidates (pilot app)

These are **not removed in Phase 1**. They are listed for a later, separately approved change.

| ID | Candidate | Reason |
| --- | --- | --- |
| INV-D1 | Faro packages (3) and `components/FrontendObservability.tsx` | Unused; replaced by the product; also includes session replay, which is out of product scope (OOS-01) |
| INV-D2 | `public/js/newrelic.js` | Unused, and it **publicly serves New Relic account, application and license identifiers** (INV-F08) |
| INV-D3 | CSP entries for New Relic and Grafana Faro | Inactive tools; widen the attack surface |
| INV-D4 | `.env.otel.example`, `NEXT_PUBLIC_FARO_*` variables | Unused configuration |
| INV-D5 | `RootLayoutShell.tsx` [OBS] | Dead code with a duplicate-mount risk |
| INV-D6 | Branches `EVSM-grafana-faro`, `EVM-custom-observability` | Superseded experiments |
| INV-D7 | Vercel CSP entries [OBS] | Unneeded with the same-origin proxy |

## 9. Integration risks and findings

| ID | Finding / risk | Severity | Recommendation |
| --- | --- | --- | --- |
| INV-F01 | Server-only monitoring variables not passed to the Amplify SSR runtime | High (silent loss) | Add them to `amplify.yml`; the product's server SDK logs once at startup when disabled |
| INV-F02 | Consent default: with no stored choice, analytics is **on** for visitors outside consent-prompt regions (based on a geo cookie) | Medium (legal) | OQ-09, legal review |
| INV-F03 | Storefront routes use `'unsafe-inline'` CSP so prerendered HTML can be cached; only the six secure route prefixes get a nonce | Info | The SDK must work in both modes; `next/script` passes the nonce where present |
| INV-F04 | `cacheComponents` forbids `Date.now()` during prerender | Medium | Server SDK uses `performance.now()` and stamps time at send (already in INV-R4) |
| INV-F05 | Real latency finding from the prototype: "Adobe GraphQL request" against `catalog-service.adobe.io` failed with a network error after about 10.5 s on all 5 observed calls | Pilot issue | Outside product scope; report to the pilot team |
| INV-F06 | Branch drift: the integration lives on `EV-OBS-01-monitoring` while the working checkout is on another branch | Medium | Pilot integration should be rebased onto the pilot's main line before Phase 2 validation |
| INV-F07 | **R1 working tree:** `.env.example` (a tracked file) contains a real MongoDB Atlas connection string with credentials. Not committed (the committed version is empty) | **High** | Restore placeholders before any commit; **rotate the database password**, since it has been shared on screen and in files |
| INV-F08 | **R2:** `public/js/newrelic.js` contains New Relic account and license identifiers in a publicly served file | Medium (browser license keys are semi-public by design, but the account is inactive) | Remove (INV-D2); revoke the key in New Relic if the account is no longer used |
| INV-F09 | No logger utility in R2; errors surface as `console.error` only | Info | The product's error collection does not depend on it; optional `console.error` capture stays off by default (F-ERR-04) |

## 10. Recommended future integration approach (pilot)

1. **One tool:** the product SDK replaces Faro and New Relic. The decommission (§8) is a separate, approved change after the product SDK is validated on staging.
2. **Same-origin proxy:**
   - the script is served from the app's origin (or bundled through npm);
   - ingest goes through a route handler that adds the secret key on the server;
   - the CSP then needs only `'self'`, and ad blockers are less likely to interfere.
3. **Mount once:**
   - client mount in the shared layout component with an idempotent `init`;
   - the consent adapter wraps `useAllowsAnalytics` and the `ev:cookie-consent-changed` event.
4. **Server:** the Next.js integration package provides `instrumentation.ts` (`register`, `onRequestError`) and fetch and Apollo wrappers. Environment variables must also be wired through `amplify.yml`.
5. **Tracing later:** add `traceparent` to same-origin API calls first (F-TRC-02), then connect to an OpenTelemetry setup on the server.
6. **Not Next.js-specific:** each of these steps maps to a framework-neutral core capability plus an optional integration (NFR-MNT-06).
