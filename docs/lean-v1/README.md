# Lean v1: one site, MongoDB, Next.js dashboard

| Field | Value |
| --- | --- |
| Date | 2026-12-10 |
| Status | Current plan. Scope reduced on the project owner's direction ([ADR-0010](../architecture/decisions/0010-lean-v1-scope.md)) |
| Replaces, for now | The multi-tenant platform design in [Phase 2](../phase-2/README.md). That design is parked, not deleted |

## 1. Goal

Collect **errors, traces, logs and performance telemetry** from one site (elementvape, browser + Next.js server) and show them in a **Next.js dashboard**, with an overview and detail pages. Keep it free to run and simple to operate.

## 2. Scope

**In v1**

| Area | What it means |
| --- | --- |
| Errors | Browser and server errors, grouped into issues, with stack, route, browser, release and occurrence history |
| Traces | One trace per server request: request span plus child spans for Magento, Adobe GraphQL and other upstream calls, shown as a waterfall |
| Logs | Server logs (`info`, `warn`, `error`) and browser `console.error`, searchable, linked to the trace they belong to |
| Telemetry | Web vitals (LCP, INP, CLS, FCP, TTFB), page views, long tasks, browser network failures, upstream call timings |
| Dashboard | Overview, Issues, Traces, Logs, Performance and Requests pages; time range, environment and release filters |
| Access | One dashboard password |

**Removed for now** (each can come back; see [§10](#10-when-to-revisit))

- Multiple users, organizations, projects, roles, SSO, personal access tokens.
- Managing multiple sites. The `app` field stays in the data because it costs nothing, but there is no UI for it.
- PostgreSQL and ClickHouse.
- Alerts and notifications.
- Published npm SDK packages, Vue/Angular integrations, the plugin system.
- OTLP ingest from third-party tools, source map upload, remote SDK config, quotas, SaaS.

**Kept from Phase 1 and 2** because they cost little and protect the site:

- Privacy: server-side scrubbing (`lib/scrub.mjs`), no personal data, browser collection only after analytics consent.
- SDK rules: never throws, sends `text/plain` beacons, batches, stays small.
- W3C Trace Context (`traceparent`) for trace IDs.
- Field names from the [Phase 2 event schema](../phase-2/data-architecture-and-event-schemas.md) where they apply.

## 3. Architecture

```mermaid
flowchart LR
  subgraph EV["elementvape (Next.js)"]
    B["Browser script<br/>monitor.js"] -->|same-origin beacon| P["/api/web-monitor/ingest<br/>(adds the key)"]
    S["Server: instrumentation.ts<br/>errors, spans, logs"]
  end
  P -->|"POST /api/ingest + key"| I
  S -->|"POST /api/ingest + key"| I
  subgraph WM["web-monitor (one Next.js app)"]
    I["Ingest route handler<br/>validate, scrub, write"]
    D["Dashboard pages<br/>(server components)"]
  end
  I --> M[("MongoDB Atlas")]
  D --> M
  U["You"] -->|password| D
```

- **web-monitor becomes one Next.js App Router app.** It holds the ingest route handler, the dashboard pages and the `monitor.js` browser script. This replaces `server.mjs`, which Vercel cannot run as-is.
- **The dashboard pages read MongoDB directly** from server components. A separate public API is not needed for one user.
- **The browser never sees the ingest key.** elementvape's existing same-origin route (`app/api/web-monitor/ingest/route.ts`) adds the key and forwards. So there is no public key to protect, and the CSP needs only `'self'`.
- **Hosting:** Vercel + Atlas, as today. Check the Vercel and Atlas plan terms before relying on free tiers for a commercial site; Vercel's Hobby plan is meant for non-commercial use.

## 4. Data model (MongoDB)

One database, five collections. Every document has `app`, `env`, `release`, `source` (`browser` or `server`) and `ts`. `ts` is stored as a `Date`, so one TTL index on it both deletes old documents and serves time-range queries.

| Collection | One document is | Key fields | Indexes |
| --- | --- | --- | --- |
| `events` | One telemetry measurement | `type` (`vital`, `pageview`, `longtask`, `network`), `route`, `name`, `value`, `rating`, `status`, `durationMs`, `ok`, `sessionId`, `traceId` | `{type, ts}`, TTL on `ts` |
| `issues` | One error group | `app`, `env`, `fingerprint`, `title`, `source`, `status` (`open`, `resolved`, `ignored`), `count`, `firstSeen`, `lastSeen`, `lastRelease`, `lastRoute`, `resolvedAt` | `{app, env, fingerprint}` unique, `{status, lastSeen}` |
| `errors` | One error occurrence | `fingerprint`, `name`, `message`, `stack`, `kind`, `route`, `traceId`, `sessionId` | `{fingerprint, ts}`, TTL on `ts` |
| `spans` | One span | `traceId`, `spanId`, `parentSpanId`, `name`, `kind`, `durationMs`, `ok`, `httpStatus`, `attrs` | `{traceId}`, TTL on `ts` |
| `logs` | One log line | `level`, `message`, `attrs`, `traceId`, `spanId` | `{traceId}`, TTL on `ts`. Text search is a case-insensitive substring match within the time range, not a text index: it finds parts of ids and paths and saves index space |

Indexes are kept to what the pages query, because on the free tier they use the same 512 MB as the data. The environment filter runs on the documents the time index selects; add `env`-led indexes only if pages get slow.

- **Issues are updated on ingest:** each error gets a fingerprint (error type + normalized message + top stack frames, with ids, numbers, line numbers, build hashes and query strings removed so one problem is not split by deploys). The ingest handler inserts the occurrence into `errors` and upserts the matching `issues` document in one update pipeline. A resolved issue goes back to `open` when an occurrence newer than the resolution arrives; ignored issues stay ignored.
- **Issues never expire;** occurrences, spans, logs and events do. Default retention is 14 days (existing `RETENTION_DAYS`).
- **Percentiles** such as p75 use MongoDB's `$percentile` aggregation operator (MongoDB 7.0 or later).

**Storage check.** Free Atlas M0 has 512 MB. Stored size per document (data + indexes) is not measured yet; measure it in step L1 with `db.collection.stats()`. Then:

```text
documents per day ≈ page views/day × events per page view + server requests/day × (1 + spans per request + logs per request)
storage ≈ documents per day × retention days × measured bytes per document
```

If the result is above about 400 MB, shorten retention, sample browser vitals, or move to a paid Atlas tier.

## 5. Collection

### Browser (existing `src/monitor.ts`)

Already sends `vital`, `pageview`, `longtask`, `network` and `error` (including `console.error`). Changes:

- Add `source`, `release` and a `traceId` read from a `<meta name="traceparent">` tag that the server renders, so a page's browser errors link to the server request that produced it.
- `console.error` is stored as a log line as well as an error (done at ingest, so the script needs no change), so the Logs page shows browser logs.

### Server (elementvape `instrumentation.ts`, `lib/observability/webMonitor.ts`)

Already sends errors (`onRequestError`, unhandled rejections) and upstream call timings from `magentoFetch` and the Apollo client. Changes:

- **Traces:** register an OpenTelemetry tracer in `instrumentation.ts`, which makes Next.js create a span for every request, route render and `fetch`. A span exporter (`lib/observability/tracing.ts`) batches finished spans and posts them to `/api/ingest`. The Magento and Apollo calls are wrapped in `traceUpstream()`, so each appears as a named span ("Magento: getCart") with its `fetch` beneath it. To limit storage the exporter skips startup spans and internal steps under 5 ms, and `WEB_MONITOR_TRACE_SAMPLE_RATE` can record only a share of requests.
- **Logs:** a `log.info / log.warn / log.error` helper in `webMonitor.ts` that attaches the active `traceId` and `spanId`. Server `console.warn` and `console.error` output is sent the same way (`WEB_MONITOR_CAPTURE_CONSOLE=false` turns that off).
- **Errors:** attach the active `traceId` to each server error, so an issue opens its trace.

This step adds three dependencies to elementvape: `@opentelemetry/api` and `@opentelemetry/sdk-trace`, which were already in its dependency tree through Grafana Faro, and `@opentelemetry/context-async-hooks`, the only new package. `@vercel/otel` was not used: it brings more packages, and Next.js already creates the request, render and fetch spans.

## 6. Ingest endpoint

`POST /api/ingest`, body `text/plain` or `application/json`, header `X-Web-Monitor-Key`.

```json
{ "app": "elementvape", "env": "production", "release": "2026.12.10", "source": "server",
  "events": [ { "kind": "span", "ts": 1765370000000, "data": { "traceId": "…", "spanId": "…", "name": "GET /product/[slug]", "durationMs": 412 } } ] }
```

- `kind` is `event`, `error`, `span` or `log`; each goes to its collection.
- The prototype format (`{ type, appId, url, ts, data }` items) is still accepted, so the current browser script and elementvape server code keep working unchanged.
- Limits: body ≤ 1 MB (server batches of 200 errors with stacks can pass 256 KB), ≤ 500 items per batch, string fields truncated. Unknown fields are dropped.
- Rejects requests without the correct key (`401`). Responds `202` after the write. Without `INGEST_KEY`, production returns `503` instead of accepting anything.
- Scrubs every item with the existing scrubbing rules before it is stored.

## 7. Dashboard (Next.js)

| Page | Shows | Detail page |
| --- | --- | --- |
| **Overview** | Errors and new issues over time, p75 LCP / INP / CLS, server request error rate and p75 duration, slowest upstream services, latest issues | — |
| **Issues** | Open issues sorted by last seen or count; resolve / ignore | Stack trace, occurrences chart, affected routes, browsers and releases, recent occurrences, link to trace and logs |
| **Traces** | Recent and slowest requests, filter by route, status, duration | Waterfall of spans with timings and attributes, related errors and logs |
| **Logs** | Log lines with level, text search and time filters | Click-through to the trace |
| **Performance** | Web vitals p75 per route and over time, rating split (good / needs improvement / poor) | Route detail: vitals, page views, long tasks |
| **Requests** | Upstream calls (Magento, Adobe GraphQL, …): count, failure rate, p75 and p95 duration | Slowest calls, with their traces |

- Shared filters in the URL: time range, environment, release.
- Charts: small SVG bar charts rendered on the server, so no chart library is needed. Tables: plain server-rendered HTML with links to detail pages.
- Login: one password (`DASHBOARD_PASSWORD`). A successful login sets an `httpOnly`, `Secure`, `SameSite=Lax` signed cookie, checked in `proxy.ts` for every dashboard page.

## 8. Security that stays

- The ingest key is required in every deployment. The Vercel deployment was unprotected when last checked: set `INGEST_KEY` and `DASHBOARD_PASSWORD` there.
- `.env.example` in this repository still contains a real MongoDB Atlas password. Put the placeholder back and change the password in Atlas.
- Scrubbing, size limits and consent gating as in §2.

## 9. Delivery plan

Rough estimates, before any of the work is broken down further.

| Step | Work | Done when | Estimate |
| --- | --- | --- | --- |
| L1 | Convert web-monitor to a Next.js app: ingest route, MongoDB store with the five collections, password login, `monitor.js` served, current summary ported to the Overview page | elementvape data shows on the new Overview page on Vercel; bytes per document measured | 20 h |
| L2 | Errors: fingerprinting, issues upsert, Issues list and detail pages, resolve / ignore | A thrown test error appears as one issue with its occurrences | 16 h |
| L3 | Traces: OpenTelemetry in elementvape, span exporter, Traces list and waterfall | A product page request shows its Magento and GraphQL child spans | 24 h |
| L4 | Logs: server log helper, browser `console.error` as logs, Logs page, trace links | A server log line opens its trace | 12 h |
| L5 | Performance and Requests pages, storage usage on the Overview page, README for setup | All six pages work with real elementvape data | 16 h |
| | **Total** | | **≈ 88 h** |

**Progress (2026-12-15):**

- **L1** done and tested locally against MongoDB 8.0: ingest in both formats, key and password checks, scrubbing, issue grouping, the Overview page.
- **L2** done and tested locally: Issues list (status tabs, source, search, sort, paging), Issue detail (occurrence chart, route / browser / OS / release breakdown, recent occurrences with stack and breadcrumbs, resolve / ignore / reopen), automatic reopening, Overview links to issues. The browser script now sends stacks, error names, and browser family + OS (never the full user agent).
- **L3** done and tested with a Next.js 16.5 test app (`cacheComponents` on, production and dev mode): Traces list (status, duration, route search, recent or slowest), trace timeline with span details, errors and logs of the trace; server errors link to their trace; Overview shows server requests (count, p75, failed) and upstream calls from traced spans. The elementvape changes are committed and pushed on its `EV-OBS-01-monitoring` branch; the site itself has not been run with tracing.
- **L4** done and tested with a Next.js 16.5 test app (`cacheComponents` on): Logs page (level, source and text filters, volume chart, expandable rows with stack and fields, link to the request trace); server `log` helper and captured `console.warn` / `console.error`, linked to their trace; browser `console.error` stored as log lines; emails and URL query strings removed. The elementvape changes are on its `EV-OBS-01-monitoring` branch (uncommitted); its tests and type-check pass.
- **L5** built and tested locally with seeded browser data and upstream calls plus live traces from the test app: Performance page (vital cards with good / needs work / poor shares, p75 over time, routes table sortable by views or slowest vital) and route detail (vitals, page views, long tasks, the elements behind LCP / INP / CLS, slowest browser requests); Requests page (count, failure rate, p75 / p95, calls over time) and call detail (percentiles, p95 over time, failure reasons, slowest and failed calls linked to their traces); Overview cards and tables link to both. Storage use was already on the Overview. The release filter listed in §2 is not built; time range and environment filters are.
- Not yet deployed to Vercel, so bytes per document on real traffic is still to be measured.

## 10. When to revisit

Bring back parts of the [Phase 2 design](../phase-2/README.md) when one of these happens:

| Trigger | What to bring back |
| --- | --- |
| A second site or team needs monitoring | Projects and keys per site ([ADR-0003](../architecture/decisions/0003-tenant-isolation-model.md)) |
| More than one person needs their own login or limited access | Users and roles ([ADR-0008](../architecture/decisions/0008-authentication-strategy.md)) |
| Storage passes about 80% of the Atlas tier after retention is reduced | Paid Atlas tier first; ClickHouse ([ADR-0002](../architecture/decisions/0002-storage-split.md)) only if queries are also slow |
| Dashboard pages take more than about 2 s at the 95th percentile | Pre-computed summaries in MongoDB first; ClickHouse if that is not enough |
| Someone has to watch the dashboard to notice problems | Alerts |
