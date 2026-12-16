# Web Monitor

Web Monitor collects errors, traces, logs and performance telemetry from a website (browser and server) and shows them in a Next.js dashboard. Data is stored in MongoDB. Each project runs its own copy: deploy it with the [deploy guide](docs/deploy.md), then connect your site with the [integration guide](docs/integration-guide.md).

Status: the lean v1 dashboard ([docs/lean-v1](docs/lean-v1/README.md)) is complete: Overview, Issues, Traces, Logs, Performance and Requests pages, plus a Grafana-style Metrics dashboard. Making it a reusable toolkit is in progress ([docs/toolkit](docs/toolkit/README.md)); steps T1 (configuration, release filter, Docker, deploy guide), T2 (script tag v2), T3 (instrumentation kit), T4 (source maps), T5 (sessions) and T6 (alerts) are done.

## What It Collects

**Browser** (`/monitor/v2.js`, built from `src/monitor.ts`; settings are `data-*` attributes on the script tag, see the [integration guide](docs/integration-guide.md#31-script-settings)):

- Core Web Vitals: LCP, CLS, INP, FCP and TTFB, with attribution data for suggested fixes
- Long main-thread tasks (over 50 ms)
- Slow files: images, stylesheets, scripts and fonts over 1 s or 500 KB (at most 5 per page view)
- JavaScript errors, unhandled promise rejections and `console.error` calls, with stack trace, browser family and OS (not the full user agent)
- Failed and slow fetch / XMLHttpRequest calls (query strings are never sent)
- Page views, including client-side route changes
- Noise filtering (browser extensions, cross-origin `Script error.`, repeats, bots), sampling, ignore rules and a consent mode
- Errors linked to the server trace that rendered the page, when the page has a `traceparent` meta tag
- A `traceparent` header on the site's own `fetch`/XHR calls, so each failed request links to the server trace behind it ([integration guide](docs/integration-guide.md#35-request-traces))
- Sessions: a random session id on everything the browser sends, and clicks (the element and its label, never typed text), with rage-click detection
- Alerts: new issue, issue came back, error spike, slow pages and failing upstream calls, to Slack, email or a webhook, with cooldowns and a history ([docs/alerts.md](docs/alerts.md))
- Readable stack traces: minified browser stacks are shown with the original file, line, function and surrounding code once the build's source maps are uploaded

**Server** (any backend that posts to the ingest endpoint):

- Request and render errors, linked to the trace of their request
- Request traces from Next.js via OpenTelemetry: the request, its render steps, and each call to another service (for example Magento GraphQL) with timings and failures
- Log lines (a `log` helper, plus server `console.warn` / `console.error` output), linked to the trace of their request

## Requirements

- Node.js 20.9 or newer
- MongoDB 7.0 or newer (MongoDB Atlas, a managed service, or the Docker Compose setup). Percentiles use the `$percentile` operator, which older versions do not have.
- Or Docker with the Compose plugin, which runs both: see [docs/deploy.md](docs/deploy.md).

## Setup

```bash
npm install
```

```bash
cp .env.template .env.local
```

Set `MONGODB_URI` in `.env.local`, then start the development server on port 4000:

```bash
npm run dev
```

Open http://localhost:4000. Without `DASHBOARD_PASSWORD`, the dashboard is open during development.

For a production build:

```bash
npm run build
```

```bash
npm start
```

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `MONGODB_URI` | — | **Required.** MongoDB connection string |
| `MONGODB_DB` | `web_monitor` | Database name |
| `RETENTION_DAYS` | `14` | Events, errors, spans and logs older than this are deleted automatically. Issues are kept |
| `INGEST_KEY` | — | Shared secret senders must provide. **Required in production**: without it ingest returns `503` |
| `DASHBOARD_PASSWORD` | — | Admin password (resolve issues, change alerts). **Required in production**: without it the dashboard returns `503` |
| `DASHBOARD_VIEWER_PASSWORD` | — | Read-only password: viewers see everything but cannot resolve issues or change alerts. Changing either password signs everyone out |
| `MONITOR_NAME` | `Web Monitor` | Name in the dashboard header, browser tab and sign-in page |
| `STORAGE_LIMIT_MB` | — | Your MongoDB plan's storage size; the Overview then shows how full storage is |
| `SOURCEMAP_KEY` | — | Key build pipelines use to upload source maps ([kit README](kit/README.md#source-maps)). Without it, uploads answer `503` |
| `SOURCEMAP_STORAGE` | `mongodb` | Where uploaded maps are kept: `mongodb` (GridFS, in the same database) or `s3` |
| `SOURCEMAP_S3_BUCKET` | — | S3 bucket for maps. Region and credentials come from `AWS_REGION` and the server's IAM role (or `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY`) |
| `SOURCEMAP_S3_PREFIX` | `sourcemaps/` | Key prefix inside the bucket |
| `MONITOR_URL` | — | The dashboard's public address, for links in alert messages |
| `SMTP_URL` | — | SMTP server for email alerts, e.g. `smtps://USER:PASSWORD@email-smtp.eu-west-1.amazonaws.com:465` |
| `ALERT_EMAIL_FROM` | — | Sender address of alert emails |
| `CRON_SECRET` | — | Protects `/api/alerts/check` for schedulers ([alerts guide](docs/alerts.md#how-checks-run)) |
| `ALERT_CHECK_INTERVAL_SECONDS` | `60` | Seconds between alert checks on long-running servers (Docker, `npm start`); `0` = off |
| `SOURCEMAP_S3_ENDPOINT` | — | Only for S3-compatible stores such as MinIO or Cloudflare R2 |

## Deploying

[docs/deploy.md](docs/deploy.md) covers Vercel + MongoDB Atlas, Docker Compose (app + MongoDB) and a plain Docker image. In short, for Vercel:

1. `vercel.json` sets the framework to Next.js. If the Vercel project was created with another framework preset, check that **Settings → Build and Deployment → Framework Preset** shows Next.js.
2. Set `MONGODB_URI`, `INGEST_KEY`, `DASHBOARD_PASSWORD` and any optional variables under **Settings → Environment Variables**, then redeploy.
3. In Atlas, allow connections from Vercel under **Network Access**. Vercel has no fixed outgoing IP addresses on most plans, so this usually means `0.0.0.0/0` together with a strong database password.
4. Set the same `INGEST_KEY` as `WEB_MONITOR_KEY` in the monitored site.

Vercel's Hobby plan is meant for non-commercial use. Check the plan terms before monitoring a commercial site with it.

## Endpoints

| Path | Purpose | Login |
| --- | --- | --- |
| `/` | Overview dashboard | Yes |
| `/metrics` | Grafana-style panels: errors, new issues, page views and failed requests with sparklines; web vital gauges; errors, traffic (with the previous period), server requests and response time over time; one vital's p50 / p75 / p90 / p95 per interval; each vital's p75 with its good / poor limits; upstream call times; top issues and errors by browser. Hover for values, click legend entries to hide series, switch any chart to a table; optional auto-refresh | Yes |
| `/issues` | Error groups: filter by status, source and text; sort; page | Yes |
| `/issues/<id>` | One issue: occurrences over time, sessions affected, affected routes / browsers / releases, the visitor's steps before each occurrence, recent stacks (browser stacks mapped to original source when maps were uploaded); resolve, ignore, reopen | Yes |
| `/activity` | Who resolved, ignored or reopened issues, changed alert rules or channels, and signed in; filter by kind | Yes |
| `/sessions` | Visitor sessions: entry and exit page, pages, clicks, errors, length; filter by errors, rage clicks or a visited page | Yes |
| `/sessions/<id>` | One session as a timeline of page views, clicks, failed requests, poor vitals and errors | Yes |
| `/traces` | Server requests: filter by status, duration and route; most recent or slowest first | Yes |
| `/traces/<traceId>` | One request as a timeline of its spans, with its errors and logs | Yes |
| `/logs` | Server and browser log lines: filter by level, source and text; each opens its request trace | Yes |
| `/performance` | Web vitals p75 with good / needs work / poor shares, p75 over time, and every route's vitals; sort by views or by the slowest | Yes |
| `/performance/route?route=<path>` | One route: vitals, page views over time, long tasks, the elements behind LCP / INP / CLS, its slowest browser requests | Yes |
| `/requests` | Calls to other services, grouped by name: count, failure rate, p75 and p95; sort by calls, p95 or failure rate | Yes |
| `/requests/call?name=<name>` | One call: duration percentiles, calls and p95 over time, failure reasons, slowest and failed calls with their traces | Yes |
| `/alerts` | Alert rules, channels (Slack, email, webhook) with a test button, and the alert history | Yes |
| `/login` | Password form | No |
| `POST /api/ingest` (also `/ingest`) | Receives telemetry | Ingest key |
| `GET/POST /api/alerts/check` | Runs the alert checks, for schedulers ([docs/alerts.md](docs/alerts.md#how-checks-run)) | `CRON_SECRET` |
| `PUT/GET/DELETE /api/sourcemaps?app=&release=[&path=]` | Uploads, lists or deletes a release's source maps (`kit/scripts/upload-sourcemaps.mjs`) | `SOURCEMAP_KEY` |
| `/monitor/v2.js` | Browser script (`/monitor.js` serves the same file for sites connected before v2) | No |
| `/healthz` | Returns `ok` | No |

### `POST /api/ingest`

The key is sent in the `X-Web-Monitor-Key` header, or as `key` in the body for browsers (`sendBeacon` cannot set headers). Bodies over 1 MB get `413`; at most 500 items per request are stored. The response is `202` once the data is written, `401` for a wrong key and `503` when MongoDB is unavailable.

Two body formats are accepted:

**Prototype format**, used by the browser script and the first server integration: an item, an array of items, or `{ "key": "...", "events": [...] }`.

```json
[{ "type": "server-span", "appId": "my-shop", "env": "production", "url": "/", "ts": 1765370000000,
   "data": { "name": "GraphQL request: getCart", "host": "example.com", "durationMs": 412, "ok": true } }]
```

| `type` | Stored in | `data` fields |
| --- | --- | --- |
| `vital` | `events` | `name`, `value`, `rating`, `attribution` |
| `pageview` | `events` | `referrer` |
| `longtask` | `events` | `duration`, `startTime` |
| `network` | `events` | `target`, `status`, `duration`, `error` |
| `error` | `errors` + `issues` | `name`, `message`, `stack`, `filename`, `line`, `kind`, `browser`, `os`, `breadcrumbs` |
| `server-error` | `errors` + `issues` | `name`, `message`, `stack`, `digest`, `kind`, `method`, `routePath`, … |
| `server-span` | `spans` | `name`, `host`, `durationMs`, `ok`, `status`, `reason`, `message` |
| `server-log` | `logs` | `level` (`debug`, `info`, `warn`, `error`), `message`, `traceId`, `spanId`, `attrs` |

An `error` with `kind: "console.error"` is also stored as an `error` log line, so the Logs page shows browser console errors.

**Lean v1 format**, for traces and logs (sent by the OpenTelemetry exporter in [docs/integration-guide.md](docs/integration-guide.md#25-server-errors-logs-request-traces-and-upstream-calls)):

```json
{ "app": "my-shop", "env": "production", "release": "a1b2c3d", "source": "server",
  "events": [
    { "kind": "span", "ts": 1765370000000, "data": { "traceId": "4bf92f3577b34da6a3ce929d0e0e4736", "spanId": "00f067aa0ba902b7",
      "name": "GET /product/[slug]", "spanKind": "server", "durationMs": 412, "ok": true } },
    { "kind": "log", "ts": 1765370000100, "data": { "level": "warn", "message": "Cart fallback used", "traceId": "4bf92f3577b34da6a3ce929d0e0e4736" } }
  ] }
```

`kind` is `event`, `error`, `span` or `log`. Unknown fields are dropped. Span `data` may also carry `parentSpanId`, `httpStatus`, `route`, `attrs` and `upstream: true` (a call to another service, listed under **Slowest upstream calls**). Spans with `spanKind: "server"` are the requests on the Traces page.

## Data

Five MongoDB collections: `events`, `errors`, `issues`, `spans` and `logs`. Each error is grouped into an issue by a fingerprint of its type, normalized message and top stack frames; numbers, ids, line numbers and build hashes are ignored, so the same problem stays one issue across deploys. A resolved issue reopens when the error happens again; an ignored one stays ignored but keeps counting. `ts` is stored as a date; a TTL index on it deletes documents after `RETENTION_DAYS`. The Overview page shows storage use and the average size per document, which is what the storage estimate in [docs/lean-v1](docs/lean-v1/README.md#4-data-model-mongodb) needs.

Data written by the earlier prototype (`events` documents with a numeric `ts`) is not shown. Its own TTL index still removes it.

## Privacy

Every item is scrubbed on the server before it is stored, whatever sent it:

- Query strings and fragments are removed from route and URL fields, and from any URL inside messages, stack traces, span names and attributes
- Email addresses become `[email]`
- Card-like numbers that pass a Luhn check become `[card]`
- `Bearer` / `Basic` tokens become `[token]`
- Strings are capped in length and nested data at 5 levels

Clicks record which element was clicked and its label, never what was typed; session ids are random and not linked to the visitor ([integration guide §3.3](docs/integration-guide.md#33-sessions)). Session replay (recording the screen) is not collected.

## Connect an App

The [instrumentation kit](kit/README.md) has files to copy into your project:

- **Next.js** ([`kit/nextjs`](kit/nextjs)): browser script, server errors, request traces, logs and upstream calls, in about 15 minutes.
- **Node.js** ([`kit/node`](kit/node)): one file with no dependencies, for Express, Connect or `node:http`.

```bash
node kit/install.mjs nextjs ../my-shop
```

Other websites need only the script tag. The [integration guide](docs/integration-guide.md) covers all cases, script settings, consent and troubleshooting.

## Project Structure

```text
.
├── app/
│   ├── page.tsx              # Overview dashboard
│   ├── metrics/              # Grafana-style dashboard
│   ├── issues/               # Issues list, issue detail, status actions
│   ├── sessions/             # Sessions list and session timeline
│   ├── alerts/               # Alert rules, channels, history; settings actions
│   ├── activity/             # Activity log (who changed what)
│   ├── api/alerts/check/route.ts  # Alert checks for schedulers
│   ├── traces/               # Traces list and trace timeline
│   ├── logs/                 # Logs list
│   ├── performance/          # Vitals per route, route detail
│   ├── requests/             # Upstream calls, call detail
│   ├── login/                # Password form and sign-in/out actions
│   ├── api/ingest/route.ts   # Ingest endpoint
│   ├── api/sourcemaps/route.ts  # Source map upload, list, delete
│   └── healthz/route.ts
├── lib/
│   ├── db.ts                 # MongoDB connection, collections, indexes
│   ├── ingest.ts             # Body parsing, normalization, fingerprints, writes
│   ├── overview.ts           # Overview aggregations
│   ├── metrics.ts            # Time series for the Metrics dashboard
│   ├── issues.ts             # Issue list, detail and status queries
│   ├── sessions.ts           # Session list, session timeline, steps before an error
│   ├── alerts/               # Rule kinds, checks, delivery (Slack, email, webhook), runner with lock
│   ├── traces.ts             # Trace list, trace detail and timeline layout
│   ├── logs.ts               # Logs list and volume chart
│   ├── performance.ts        # Vitals per route, rating shares, route detail
│   ├── requests.ts           # Upstream call stats and call detail
│   ├── insights.ts           # Health score and suggestions
│   ├── config.ts             # Deployment settings (name, storage limit)
│   ├── sourcemaps.ts         # Source map storage, cleanup and stack resolving
│   ├── sourcemap-storage.ts  # Map files in MongoDB GridFS or S3
│   ├── scrub.ts              # Personal-data scrubbing
│   ├── audit.ts              # Activity log writes and queries
│   └── auth.ts, session.ts, secrets.ts  # Session cookie (role and name), admin checks, secret comparison
├── components/               # Sidebar (collapsible; state kept in a cookie), page header, filter bar, tables, bar chart, vital cards
│   └── charts/               # Metrics panels: time series (client), gauges, stats, bar gauges, auto-refresh
├── proxy.ts                  # Requires the login cookie on dashboard pages
├── instrumentation.ts        # Alert check timer on long-running servers
├── Dockerfile, docker-compose.yml, .env.template   # Self-hosting (docs/deploy.md)
├── kit/                      # Instrumentation kit copied into monitored apps (kit/README.md)
├── src/monitor.ts            # Browser script source
└── tsup.config.ts            # Builds public/monitor/v2.js
```
