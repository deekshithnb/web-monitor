# Sightglass

Sightglass collects errors, traces, logs and performance telemetry from a website (browser and server) and shows them in a Next.js dashboard. Data is stored in MongoDB. Each project runs its own copy: deploy it with the [deploy guide](docs/deploy.md), then connect your site with the [integration guide](docs/integration-guide.md).

Status: the lean v1 dashboard ([docs/lean-v1](docs/lean-v1/README.md)) is complete: Overview, Issues, Traces, Logs, Performance and Requests pages, plus a Metrics dashboard of charts and gauges. Making it a reusable toolkit is in progress ([docs/toolkit](docs/toolkit/README.md)); steps T1 (configuration, release filter, Docker, deploy guide), T2 (script tag v2), T3 (instrumentation kit), T4 (source maps), T5 (sessions) and T6 (alerts) are done.

## What It Collects

**Browser** (`/monitor/v2.js`, built from `src/monitor.ts`; settings are `data-*` attributes on the script tag, see the [integration guide](docs/integration-guide.md#31-script-settings)):

- Core Web Vitals: LCP, CLS, INP, FCP and TTFB, with attribution data for suggested fixes
- Full page load time of each page (end of the load event, and DOMContentLoaded) from the browser's navigation timing
- Long main-thread tasks (over 50 ms)
- Slow files: images, stylesheets, scripts and fonts over 1 s or 500 KB (at most 5 per page view)
- JavaScript errors, unhandled promise rejections and `console.error` calls, with stack trace, browser family and OS (not the full user agent)
- Failed and slow fetch / XMLHttpRequest calls (query strings are never sent)
- Page views, including client-side route changes; the first page view of a visit carries its referrer, the `utm_source`, `utm_medium` and `utm_campaign` tags, and whether the link had an ad click id (`gclid`, `msclkid` and similar; never the id itself)
- Visitor country as a two-letter code, from the header the hosting platform adds to each request (Vercel, Cloudflare, CloudFront, Netlify); the site's ingest route passes it on, and IP addresses are never stored
- Device type (mobile, tablet, desktop), browser and its major version, and OS with its major version where the browser reports it, sent once per batch; never the full user agent or screen size
- Noise filtering (browser extensions, cross-origin `Script error.`, repeats, bots), sampling, ignore rules and a consent mode
- Errors linked to the server trace that rendered the page, when the page has a `traceparent` meta tag
- A `traceparent` header on the site's own `fetch`/XHR calls, so each failed request links to the server trace behind it ([integration guide](docs/integration-guide.md#34-request-traces))
- Live visitors: a small ping every 60 seconds while a tab is visible (every visitor, whatever the sample rate), for the **Live now** count on the home page; a tab keeps one random id in `sessionStorage` (cleared when it closes) so page changes do not count twice
- Releases and deploys: each release compared with the previous one, deploy markers on the charts, and a "bad release" alert; deploys are detected from the data and can be reported by any pipeline ([docs/deploys.md](docs/deploys.md))
- Alerts: new issue, issue came back, error spike, slow pages, failing upstream calls and bad releases, to Slack, email or a webhook, with cooldowns and a history ([docs/alerts.md](docs/alerts.md))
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

## Tests

```bash
npm test
```

Runs the whole suite (about 160 tests, under 10 seconds) with [Vitest](https://vitest.dev). Integration tests use a real MongoDB: a temporary MongoDB 8 that the tests start and stop themselves (downloaded once on first run), or the server in `MONGODB_URI` if set. Each test file gets its own database, dropped afterwards. `npm run test:watch` reruns tests on save.

| Folder | Covers |
| --- | --- |
| `tests/unit` | Error grouping (fingerprints), the ingest formats, privacy scrubbing (emails, cards, tokens, query strings), alert rule and channel forms, release comparison, deploy reports, sign-in tokens and roles, filters, chart buckets, formatting, stack parsing |
| `tests/integration` | `/ingest` (keys, limits, what is stored), issues (grouping, reopening, ignored, first release), every alert rule end to end with a signed webhook, cooldowns and the run lock, the Issues / Logs / Live / Releases / Performance / Metrics queries, source map upload and stack resolving, `/api/deploys`, `/api/sourcemaps`, `/api/alerts/check`, `/api/live` |
| `tests/browser` | The browser script in a simulated browser: page views, errors and noise filters, ignore rules, consent, sampling, `traceparent` headers, page load time, the live visitor tab id and nothing else stored, bots |
| `tests/kit` | `install.mjs` on a throwaway Next.js project, `mark-deploy.mjs` on simulated GitHub Actions and Amplify builds, `upload-sourcemaps.mjs`, and the Next.js kit's settings (app id from package.json) and script route |
| `tests/package` | The `@deekshithnb/web-monitor` npm package: its catch-all route, `web-monitor init` on throwaway projects (fresh, `src/`, existing files, run twice) and the packed package's files and entry points |

**CI.** `.github/workflows/ci.yml` runs on every push and pull request: install, build the browser script, type check, tests (against a MongoDB 8 service container), `next build`, and a size budget that fails if the browser script grows past 12 KB gzipped. `.github/workflows/publish-package.yml` publishes the Next.js package (`packages/next`) to npm and GitHub Packages when a `web-monitor-v<version>` tag is pushed.

## Configuration

Settings are environment variables: `.env.local` for local development, `.env` for Docker Compose, and the host's settings (for example Vercel → **Settings → Environment Variables**) in production. [`.env.template`](.env.template) lists them all with comments. Generate secrets with `openssl rand -hex 32` and keep them out of git.

### Required

The monitor does not run in production without these three.

| Variable | Example | Purpose | If missing |
| --- | --- | --- | --- |
| `MONGODB_URI` | `mongodb+srv://user:pass@cluster0.example.mongodb.net` | MongoDB 7.0+ connection string. Docker Compose sets it for you | Pages show "Storage unavailable"; ingest answers `503` |
| `INGEST_KEY` | 64 hex characters | Secret every site sends with its data (`X-Web-Monitor-Key`). Keep it on servers only | Production ingest answers `503`. In development, ingest accepts data without a key |
| `DASHBOARD_PASSWORD` | a long random password | Admin sign-in: can resolve issues and change alerts | Production dashboard answers `503`. In development, the dashboard is open without signing in |

### Good to have

Not required, but set them in every production copy.

| Variable | Default | Purpose | Why set it |
| --- | --- | --- | --- |
| `MONITOR_URL` | — | The dashboard's public address, e.g. `https://monitor.example.com` | Alert messages link to the dashboard. Without it, alerts sent by the timer have no link |
| `MONITOR_NAME` | `Sightglass` | Name in the sidebar, browser tab and sign-in page, e.g. `Shop Monitor` | Tells copies for different projects apart |
| `DASHBOARD_VIEWER_PASSWORD` | — | Read-only sign-in: sees every page, cannot resolve issues or change alerts | Share the dashboard without sharing admin rights. Changing either password signs everyone out |
| `MONITOR_FEATURES_OFF` | (none) | Server metric intake to skip: any of `routes,health,actions,events` ([docs/server-metrics.md](docs/server-metrics.md)) | A kill switch per feature, without redeploying sites |
| `ROLLUP_DAYS_5M` / `_1H` / `_1D` | `2` / `35` / `400` | How long server metric rollups are kept per bucket size | Shorter for less storage |
| `RETENTION_DAYS` | `14` | Days events, errors, traces and logs are kept; older data is deleted automatically. Issues are kept | Match it to your storage size and how far back you look |
| `STORAGE_LIMIT_MB` | — | Your MongoDB plan's storage size, e.g. `512` | The Overview shows how full storage is |
| `SOURCEMAP_KEY` | — | Key build pipelines use to upload source maps | Readable browser stack traces ([Step 3](#step-3-readable-stack-traces-source-maps)). Without it, uploads answer `503` |

### Only for specific features

| Feature | Variable | Default | Purpose |
| --- | --- | --- | --- |
| Email alerts | `SMTP_URL` | — | SMTP server, e.g. `smtps://USER:PASSWORD@smtp.example.com:465`; URL-encode special characters in the password |
| Email alerts | `ALERT_EMAIL_FROM` | — | Sender address, e.g. `Sightglass <alerts@example.com>`; must be allowed by the SMTP server |
| Alerts on serverless hosting (Vercel) | `CRON_SECRET` | — | Protects `/api/alerts/check`, which a scheduler calls every minute or few ([alerts guide](docs/alerts.md#how-checks-run)). Without it the endpoint answers `503` |
| Alerts on long-running servers | `ALERT_CHECK_INTERVAL_SECONDS` | `60` | Seconds between alert checks on Docker, VMs, `npm start`; `0` turns the timer off |
| Source maps in S3 | `SOURCEMAP_STORAGE` | `mongodb` | `mongodb` (stored in the same database) or `s3` |
| Source maps in S3 | `SOURCEMAP_S3_BUCKET` | — | Bucket for the maps (required with `s3`) |
| Source maps in S3 | `SOURCEMAP_S3_PREFIX` | `sourcemaps/` | Key prefix inside the bucket |
| Source maps in S3 | `SOURCEMAP_S3_ENDPOINT` | — | Only for S3-compatible stores that are not AWS |
| Source maps in S3 | `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | — | Region and credentials; leave the keys out when the server has an IAM role |
| Several copies on one cluster | `MONGODB_DB` | `web_monitor` | Database name; use one per project or environment |
| Docker image | `NEXT_OUTPUT`, `PORT` | set by the `Dockerfile` | Standalone server build and port `4000`; `PORT` in `.env` changes the host port in Docker Compose |

### Example: a production `.env`

```env
# Required
MONGODB_URI=mongodb+srv://monitor:<password>@cluster0.example.mongodb.net
INGEST_KEY=<openssl rand -hex 32>
DASHBOARD_PASSWORD=<long random password>

# Good to have
MONITOR_URL=https://monitor.example.com
MONITOR_NAME=Shop Monitor
DASHBOARD_VIEWER_PASSWORD=<another password>
RETENTION_DAYS=14
STORAGE_LIMIT_MB=512
SOURCEMAP_KEY=<openssl rand -hex 32>

# Email alerts (optional)
SMTP_URL=smtps://<user>:<password>@smtp.example.com:465
ALERT_EMAIL_FROM=Shop Monitor <alerts@example.com>

# On Vercel only
CRON_SECRET=<openssl rand -hex 32>
```

### Variables on the monitored site

These go on the **site** you connect, not on the monitor ([Integrate a Site](#integrate-a-site-step-by-step)).

**Next.js kit** (the install command writes the first four to `.env.local`; sites set up with an earlier kit may use `NEXT_PUBLIC_WEB_MONITOR_APP_ID`, `_ENV` and `_RELEASE`, which still work):

| Variable | Required | Purpose |
| --- | --- | --- |
| `WEB_MONITOR_URL` | Yes | The monitor's URL. Empty = monitoring off, and no browser script |
| `WEB_MONITOR_KEY` | Yes | The monitor's `INGEST_KEY`. Server only: never prefix it with `NEXT_PUBLIC_` |
| `WEB_MONITOR_APP_ID` | Good to have | App id shown in the dashboard. Defaults to the project's package.json name (without its `@scope/`) |
| `WEB_MONITOR_ENV` | Good to have | Environment, e.g. `production`; defaults to `NODE_ENV` |
| `WEB_MONITOR_RELEASE` | Good to have | Release, e.g. the commit hash; needed for the release filter and source maps. On Vercel it defaults to the deployed commit |
| `WEB_MONITOR_TRACE_SAMPLE_RATE` | No (`1`) | Share of server requests traced, `0`–`1`, for busy sites |
| `WEB_MONITOR_CAPTURE_CONSOLE` | No (`true`) | `false` = don't send server `console.warn` / `console.error` |
| `WEB_MONITOR_ROUTE_METRICS` / `_SERVER_HEALTH` / `_ACTIONS` / `_EVENTS` | No (`true`) | `false` turns that package 2.0 feature off ([docs/server-metrics.md](docs/server-metrics.md)) |
| `WEB_MONITOR_FLUSH` | No (detected) | When server data is sent: `request` sends each request's spans, errors and logs as it ends, which serverless hosts (AWS Lambda and Amplify, Vercel, Netlify; detected automatically) need because they freeze the server after the response; `interval` sends every 2 seconds |

To check a deployed site, open `/api/web-monitor/status` on it: it says whether monitoring and tracing run, how server data is sent, whether the host keeps the function alive for the send, and the monitor's answer to the last send (for example `202`, or `401` for a key that does not match `INGEST_KEY`). Settings are shown only as set or not set.

**Node.js kit:**

| Variable | Required | Purpose |
| --- | --- | --- |
| `WEB_MONITOR_URL` | Yes | The monitor's URL. Empty = monitoring off |
| `WEB_MONITOR_KEY` | Yes | The monitor's `INGEST_KEY` |
| `WEB_MONITOR_APP_ID` | Yes | App id shown in the dashboard |
| `WEB_MONITOR_ENV` | Good to have | Environment; defaults to `NODE_ENV` |
| `WEB_MONITOR_RELEASE` | Good to have | Release, e.g. the commit hash |
| `WEB_MONITOR_TRACE_SAMPLE_RATE` | No (`1`) | Share of requests traced, `0`–`1` |
| `WEB_MONITOR_CAPTURE_CONSOLE` | No (`true`) | `false` = don't send `console.warn` / `console.error` |

**Source map upload (build pipeline):**

| Variable | Required | Purpose |
| --- | --- | --- |
| `WEB_MONITOR_URL` | Yes | The monitor's URL |
| `WEB_MONITOR_SOURCEMAP_KEY` | Yes | The monitor's `SOURCEMAP_KEY` (not the ingest key) |
| App id and release | Yes | Read from `WEB_MONITOR_APP_ID` and `WEB_MONITOR_RELEASE` (or their `NEXT_PUBLIC_` forms; on Vercel the release defaults to the deployed commit), or passed as `--app` and `--release`. The release must match the one the browser reports |

Sites that use only the script tag need no variables: the settings are `data-*` attributes on the tag, and the ingest key lives in the forwarding endpoint on your server ([Path B](#path-b-any-website-with-a-script-tag)).

## Deploying

[docs/deploy.md](docs/deploy.md) covers Vercel + MongoDB Atlas, Docker Compose (app + MongoDB) and a plain Docker image. In short, for Vercel:

1. `vercel.json` sets the framework to Next.js. If the Vercel project was created with another framework preset, check that **Settings → Build and Deployment → Framework Preset** shows Next.js.
2. Set `MONGODB_URI`, `INGEST_KEY`, `DASHBOARD_PASSWORD` and any optional variables under **Settings → Environment Variables**, then redeploy.
3. In Atlas, allow connections from Vercel under **Network Access**. Vercel has no fixed outgoing IP addresses on most plans, so this usually means `0.0.0.0/0` together with a strong database password.
4. Set the same `INGEST_KEY` as `WEB_MONITOR_KEY` in the monitored site.

Vercel's Hobby plan is meant for non-commercial use. Check the plan terms before monitoring a commercial site with it.

## Endpoints

Every dashboard page has a clock button in its header that sets the **time zone** and a **12- or 24-hour clock** for all times on the dashboard: tables, chart labels and tooltips, and "updated" stamps. Search by city, country, zone id or abbreviation ("india", "new york", "pst"). It starts on the browser's own time zone and clock, follows the browser while "Use my browser's time zone" is selected, and is saved per browser in a cookie, so each person keeps their own setting. Chart intervals and stored data stay in UTC, as do alert messages.

Tables on Issues, Performance, Requests, Traces, Devices and Traffic have a **CSV** button that downloads the table as shown, with the page's filters and the chosen time zone. The file is built in the browser from the table, so no extra query runs. Cells that start like a spreadsheet formula are saved as text.

| Path | Purpose | Login |
| --- | --- | --- |
| `/` | Overview dashboard. At the top: a one-line **status** (the worst problem, new issues and how traffic compares) with the health score and what lowered it, and when data last arrived; **key numbers** (page views, errors per 100 page views, main content load, server response, failed requests) with a trend against the previous period of the same length and a sparkline; **Needs attention**, at most five ranked items from the performance diagnosis, new or reopened issues and failing upstream calls, each with a link; and, when nothing has arrived for 30 minutes, a **data-flow check** (`INGEST_KEY` set, batches refused for a wrong key, whether the site's route is delivering, consent). Then **Live now**: visitors active in the last 2 minutes, the pages they are on, their device types and countries, updated every 60 seconds | Yes |
| `/metrics` | Dashboard panels: errors, new issues, page views and failed requests with sparklines; web vital gauges; errors, traffic (with the previous period), server requests and response time over time; one vital's p50 / p75 / p90 / p95 per interval; each vital's p75 with its good / poor limits; upstream call times; top issues and errors by browser. Hover for values, click legend entries to hide series, switch any chart to a table; optional auto-refresh | Yes |
| `/issues` | Error groups: filter by status, source and text; sort; page. An **errors over time** chart (browser and server stacked, deploy markers) follows every filter and the status tab | Yes |
| `/issues/<id>` | One issue: occurrences over time, affected routes / browsers / releases, breadcrumbs (recent navigations and console errors) for each occurrence, recent stacks (browser stacks mapped to original source when maps were uploaded); resolve, ignore, reopen | Yes |
| `/activity` | Who resolved, ignored or reopened issues, changed alert rules or channels, and signed in; filter by kind | Yes |
| `/traces` | Server requests: filter by status, duration and route; most recent or slowest first | Yes |
| `/traces/<traceId>` | One request as a timeline of its spans, with its errors and logs | Yes |
| `/logs` | Server and browser log lines: filter by level, source and text; each opens its request trace. A **log lines over time** chart, stacked by level (errors, warnings, info, debug), follows the filters, e.g. Level: Errors + Source: Server for server errors over time | Yes |
| `/performance` | Page load time p75 (to the end of the load event, and DOMContentLoaded) site-wide and per route, with a "Slowest load first" sort; Web vitals p75 with good / needs work / poor shares, p75 over time, and every route's vitals; sort by views or by the slowest. **What's slowing the site down** explains each vital that is not good in plain words: what visitors experience, the main cause (where a slow visit's time goes, such as server response, image download or a click handler, and the element involved) and fixes for that cause | Yes |
| `/traffic` | Where visits come from: Direct, Search, Social, Email, Paid and Other sites with their share and a chart over time, the top sources, campaigns (from `utm_*` tags) and landing pages, and countries with visits, page views, load time, LCP and errors. A visit is the first page view of a page load that did not come from the site itself. Live now on the Overview also lists visitors by country | Yes |
| `/devices` | Mobile, tablet and desktop share of page views and visits (full page loads that start a visit), page views by device over time, load time and every vital's p75 per device, and browsers, browser versions, operating systems and OS versions with their load time, LCP and errors; a device filter narrows the browser and OS tables. **Live by device** at the top: visitors on the site now per device and the last 15 minutes of page views, load time, LCP, INP, CLS and errors, updated every 30 seconds | Yes |
| `/performance/route?route=<path>` | One route: page load time and DOMContentLoaded p75, vitals, page views over time, long tasks, the elements behind LCP / INP / CLS, its slowest browser requests, and **What's slowing this page down** with causes and fixes for that page, including render-blocking files | Yes |
| `/requests` | Calls the site's server makes to other services, grouped by name: count, failure rate, p75 and p95; sort by calls, p95 or failure rate. Every server-side `fetch` Next.js traces is listed as `METHOD host/path` (ids in the path grouped as `:id`) without code changes; calls wrapped in `traceUpstream()` keep their own name and are counted once. **Served from cache** shows the share of server fetch calls Next.js answered from its data cache (overall and per call); a call's page splits them into served from the cache, cache empty or expired, and caching off, explains each Next.js cache reason in plain words and suggests what to change when most calls skip or miss the cache | Yes |
| `/requests/call?name=<name>` | One call: duration percentiles, calls and p95 over time, failure reasons, slowest and failed calls with their traces | Yes |
| `/releases` | Every release compared with the one before it (browser errors per page view, new issues, vitals), marked Worse / Normal / Better / Too early; each release opens with its deploy details, new issues and issues that got worse ([docs/deploys.md](docs/deploys.md)) | Yes |
| `/server` | Server health (package 2.0): whether slowness comes from our server, the backend services or cold starts; instances, memory, event-loop delay, CPU and cold starts with charts; a memory leak check; and the monitoring's own drops and intake ([docs/server-metrics.md](docs/server-metrics.md)) | Yes |
| `/actions` | Server actions wrapped in `monitorAction()`: calls, failure rate (handled failures and errors), typical and slowest-5% time, top failure reasons, trend | Yes |
| `/events` | Business events from `track()`: counts against the previous period, totals of number properties, common values, conversion between two chosen events, with errors and deploys on the same chart | Yes |
| `/alerts` | Alert rules (including **Server action failing** and **Event missing**), channels (Slack, email, webhook) with a test button, and the alert history | Yes |
| `/login` | Password form | No |
| `POST /api/ingest` (also `/ingest`) | Receives telemetry | Ingest key |
| `GET /api/live` | Live visitor count for the home page (`?env=`) | Yes |
| `POST /api/deploys` | Deploy reports from pipelines (`scripts/mark-deploy.mjs`): commit, branch, author, link ([docs/deploys.md](docs/deploys.md#post-apideploys)) | `INGEST_KEY` |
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
| `pageview` | `events` | `referrer`, `landing`, `utm` (`source`, `medium`, `campaign`), `paid` |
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

Nothing identifies a visitor: there are no visitor or session ids and no click tracking; the live visitor count uses a random id per tab that the browser deletes when the tab closes. Session replay (recording the screen) is not collected.

## Integrate a Site: Step by Step

This section takes a site from nothing to fully monitored. Follow **Step 1**, then the one path in **Step 2** that matches your site, then the optional steps you want. The detailed references are the [instrumentation kit](kit/README.md), the [integration guide](docs/integration-guide.md) and the [alerts guide](docs/alerts.md).

### Step 1. Get the monitor ready

1. **Deploy a monitor** for this project ([Deploying](#deploying), [deploy guide](docs/deploy.md)). Every project gets its own copy, database and passwords.
2. **Check it runs:** `https://<monitor URL>/healthz` returns `ok`.
3. **Note three values** you will need on the site:

| Value | Where it comes from | Example |
| --- | --- | --- |
| Monitor URL | Where you deployed it | `https://monitor.example.com` |
| Ingest key | The monitor's `INGEST_KEY` | `openssl rand -hex 32` output |
| App id, environment, release | You choose them | `my-shop`, `production`, the commit hash |

The **app id** names the site in the dashboard. The **release** should change with every deploy (a commit hash or version); it powers the release filter and readable stack traces.

**Keep the ingest key on the server.** In every path below the browser sends to an endpoint on *your own* domain, and your server adds the key. A key in the browser can be read by anyone, who could then send fake data.

### Step 2. Connect the site (choose one)

| Your site | Path | Time | What you get |
| --- | --- | --- | --- |
| Next.js (App Router) | [A](#path-a-nextjs-app-router) | ~5 min | Browser + server: errors, traces, logs, upstream calls, vitals, live visitors |
| Any other website: HTML, WordPress, Magento, React/Vue/Angular SPA | [B](#path-b-any-website-with-a-script-tag) | ~10 min | Browser: errors, vitals, failed requests, slow files, page views, live visitors |
| A Node.js backend (Express, Connect, `node:http`) | [C](#path-c-nodejs-backend) | ~10 min | Server: errors, traces, logs, upstream calls |
| Another backend (PHP, Python, Java, Go…) | [D](#path-d-any-other-backend-over-http) | varies | Server errors and upstream calls over HTTP |

A site with a separate front end and back end uses two paths, for example **B** for a React app and **C** for its Express API, with the same app id or two different ones.

#### Path A: Next.js (App Router)

**A1. Install the package.** In your Next.js project (App Router, Next.js 15.3+), with the monitor URL and `INGEST_KEY` from Step 1:

```bash
npx @deekshithnb/web-monitor init
```

It installs [`@deekshithnb/web-monitor`](packages/next/README.md), creates a one-line `instrumentation.ts` and a one-line route at `app/api/web-monitor/[...path]/route.ts`, adds `<WebMonitor />` to the root layout, and writes the URL and key to `.env.production`. It never overwrites a file; anything it could not do safely (an existing `instrumentation.ts`, a `proxy.ts` that guards `/api/*`) is printed under **Still to do** with the lines to add.

**A2. Try it, commit, deploy.**

1. `npm run build && npm start` (`next dev` does not read `.env.production`), open a few pages, and check that `/api/web-monitor/ingest` answers `204` in DevTools → Network and that page views appear on the monitor.
2. Commit the changed files, **`.env.production` included** (`init` adds `!.env.production` to `.gitignore` if needed).
3. Deploy. Nothing to set on the host: Next.js reads `.env.production` at build and runtime, so Vercel, AWS Amplify (no `amplify.yml` changes), EC2 and Docker all work the same. The ingest key is in git this way; it can only send data.

That's the setup. The full steps, settings and upgrade notes are in the [package README](packages/next/README.md#installation). In the optional steps A3–A5 below, use `<WebMonitor />` for `<WebMonitorScript />` and import from `@deekshithnb/web-monitor` and `@deekshithnb/web-monitor/server` instead of `@/lib/web-monitor/…`: the props and functions are the same. Updates are `npm update @deekshithnb/web-monitor`; deploy reports and source maps are `npx web-monitor mark-deploy` and `npx web-monitor upload-sourcemaps`.

**Or copy the kit files into the project** instead of using the package, for projects that want to change them. From this repository:

```bash
node kit/install.mjs nextjs ../my-shop --url https://monitor.example.com --key <INGEST_KEY> --app my-shop
```

That does the whole setup, and prints anything it could not do under **Still to do**:

| It… | Details |
| --- | --- |
| Copies the kit files | Into `src/` when the project has one. Never overwrites a file; a file you already have with other content is listed for you to merge |
| Installs three OpenTelemetry packages | With the project's package manager (npm, pnpm, yarn or bun) |
| Writes `.env.local` | `WEB_MONITOR_URL`, `WEB_MONITOR_KEY`, `WEB_MONITOR_APP_ID`, `WEB_MONITOR_ENV`; only those not set yet. Makes sure git ignores the file |
| Adds `<WebMonitorScript />` to the root layout | Just before `</body>`, with its import. Skipped with a note if the layout has an unusual shape |
| Checks `proxy.ts` / `middleware.ts` and an existing `instrumentation.ts` | Tells you what to change; it never edits them |

The flags are optional: without them the variables are added empty for you to fill in, which keeps the key out of your shell history. `--env production` sets the environment, and `--no-install`, `--no-env` and `--no-layout` skip a step. Running the command again is safe.

The kit files it adds:

| File | Purpose |
| --- | --- |
| `instrumentation.ts` | Starts the monitor and tracing when the server starts; reports request and render errors |
| `lib/web-monitor/server.ts` | Sender, `log`, `traceUpstream`, `recordServerError`, server `console` capture |
| `lib/web-monitor/tracing.ts` | OpenTelemetry tracing; continues the `traceparent` header the browser script adds |
| `lib/web-monitor/settings.ts` | Reads the `WEB_MONITOR_*` settings |
| `lib/web-monitor/WebMonitorScript.tsx` | The browser script tag |
| `lib/web-monitor/TraceMeta.tsx` | Links browser errors on a page to the request that rendered it |
| `app/api/web-monitor/monitor.js/route.ts` | Serves the browser script from your own domain |
| `app/api/web-monitor/ingest/route.ts` | Forwards browser data to the monitor and adds the key |
| `scripts/upload-sourcemaps.mjs` | Source map upload for the build pipeline ([Step 3](#step-3-readable-stack-traces-source-maps)) |

With the copied kit, **set the same variables on your host** for production (for example Vercel → **Settings → Environment Variables**; on AWS Amplify also see [§2.1 of the integration guide](docs/integration-guide.md#21-hosting-notes)):

```env
WEB_MONITOR_URL=https://monitor.example.com   # empty = monitoring off
WEB_MONITOR_KEY=<the monitor's INGEST_KEY>     # server only; never prefix it with NEXT_PUBLIC_
WEB_MONITOR_APP_ID=my-shop                      # empty = no browser script
WEB_MONITOR_ENV=production                      # optional; defaults to NODE_ENV
WEB_MONITOR_RELEASE=                            # optional; on Vercel it defaults to the deployed commit
```

Deploy, and the site reports browser data, server errors, request traces and logs. The steps below are optional, for the package and the kit alike.

**A3. Script options (optional).** Pass props to `<WebMonitorScript />` in the root layout:

```tsx
<WebMonitorScript
  consent="required"                         // send nothing until WebMonitor.setConsent(true)
  sampleRate={0.5}                           // performance data from half of the page loads (errors are always sent)
  ignoreErrors="Loading chunk,/^AbortError/" // text or /regex/, comma-separated
  ignoreUrls="chat-widget,ads.example.com"   // third-party scripts and calls to ignore
  traceOrigins={["https://api.example.com"]} // other origins that accept a traceparent header (CORS must allow it)
  nonce={nonce}                              // if your CSP uses nonces
/>
```

On a consent banner, call `window.WebMonitor?.setConsent(true)` when the visitor accepts and `setConsent(false)` when they decline.

**A4. Link page errors to the server request (optional).** In pages whose browser errors you want to trace back to the request that rendered them:

```tsx
import { Suspense } from "react";
import { TraceMeta } from "@/lib/web-monitor/TraceMeta";

export default function ProductPage() {
  return (
    <>
      <Suspense fallback={null}>
        <TraceMeta />
      </Suspense>
      {/* page content */}
    </>
  );
}
```

`TraceMeta` makes that part of the page render per request, so leave it out of pages you want fully static. The page's later `fetch` and XHR calls are linked automatically: the script adds a `traceparent` header to same-origin requests, and the kit continues that trace.

**A5. Instrument your own code (optional).** Uncaught request and render errors are reported without any code. Add these where they help:

```ts
import { log, recordServerError, traceUpstream } from "@/lib/web-monitor/server";

// A call to another service (Magento, payments, search): timed, failures recorded,
// listed under Requests and shown inside the request's trace.
const cart = await traceUpstream("Magento: getCart", MAGENTO_GRAPHQL_URL, async (report) => {
  const res = await fetch(MAGENTO_GRAPHQL_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body });
  const json = await res.json();
  // Failures that don't throw, such as GraphQL errors inside a 200 response:
  if (json.errors) report({ ok: false, status: res.status, reason: "graphql", message: json.errors[0]?.message });
  return json.data;
});

// Log lines, linked to the current request's trace. Values go in the second argument.
log.info("Cart loaded", { items: cart.items.length });
log.warn("Price fallback used", { sku });

// Errors you catch yourself.
try {
  await sendConfirmationEmail(order);
} catch (error) {
  recordServerError(error, "/checkout", { kind: "email" });
}
```

**Sites set up with an earlier kit** keep working: the `NEXT_PUBLIC_WEB_MONITOR_*` variables are still read, and the `next.config.ts` rewrite to `/api/web-monitor/monitor.js` can stay (the new route takes over the same path) or be removed. To update, run the install command again: it adds the new files and lists the changed ones to merge.

#### Path B: Any website with a script tag

**B1. Add a forwarding endpoint on your own domain** that passes the browser's batches to the monitor and adds the key. Pick the one for your server.

*Nginx* (also serves the script from your domain, so no CSP change is needed):

```nginx
# Inside your site's server { } block.
location = /web-monitor/monitor.js {
    proxy_pass https://monitor.example.com/monitor/v2.js;
    proxy_ssl_server_name on;
    proxy_set_header Host monitor.example.com;
    proxy_set_header Cookie "";
}

location = /web-monitor/ingest {
    limit_except POST { deny all; }
    client_max_body_size 256k;
    proxy_pass https://monitor.example.com/ingest;
    proxy_ssl_server_name on;
    proxy_set_header Host monitor.example.com;
    proxy_set_header Cookie "";                          # never forward the site's cookies
    proxy_set_header X-Web-Monitor-Key "<INGEST_KEY>";
    proxy_connect_timeout 3s;
    proxy_read_timeout 5s;
}
```

Reload with `sudo nginx -t && sudo systemctl reload nginx`.

*PHP* (WordPress, Magento, any PHP host without Nginx access): save as `web-monitor-ingest.php` in the web root, and set `WEB_MONITOR_URL` and `WEB_MONITOR_KEY` in the server environment (or replace the `getenv` calls):

```php
<?php
// Forwards browser telemetry to the web monitor and adds the ingest key,
// so the key never reaches the browser. Always answers 204: a monitor
// outage must never affect visitors.
if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    http_response_code(405);
    exit;
}
$max = 256 * 1024;
$body = file_get_contents('php://input', false, null, 0, $max + 1);
if ($body === false || strlen($body) > $max) {
    http_response_code(413);
    exit;
}
$url = rtrim((string) getenv('WEB_MONITOR_URL'), '/');
$key = (string) getenv('WEB_MONITOR_KEY');
if ($url !== '' && $key !== '') {
    $ch = curl_init($url . '/ingest');
    curl_setopt_array($ch, [
        CURLOPT_POST => true,
        CURLOPT_POSTFIELDS => $body,
        CURLOPT_HTTPHEADER => ['Content-Type: text/plain', 'X-Web-Monitor-Key: ' . $key],
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_CONNECTTIMEOUT => 3,
        CURLOPT_TIMEOUT => 5,
    ]);
    curl_exec($ch);
    curl_close($ch);
}
http_response_code(204);
```

*Node.js / Express* (an SPA served by a Node server):

```js
app.post("/web-monitor/ingest", express.text({ type: "*/*", limit: "256kb" }), async (req, res) => {
  try {
    await fetch(`${process.env.WEB_MONITOR_URL.replace(/\/$/, "")}/ingest`, {
      method: "POST",
      headers: { "Content-Type": "text/plain", "X-Web-Monitor-Key": process.env.WEB_MONITOR_KEY },
      body: req.body,
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    // Best effort: never let a monitor outage affect visitors.
  }
  res.status(204).end();
});
```

**B2. Add the script tag to every page**, in the `<head>`:

```html
<!-- With the Nginx setup (script and endpoint on your domain): -->
<script
  src="/web-monitor/monitor.js"
  data-endpoint="/web-monitor/ingest"
  data-app-id="my-site"
  data-env="production"
  data-release="2026.12.17"
  defer
></script>

<!-- With the PHP or Express endpoint (script loaded from the monitor): -->
<script
  src="https://monitor.example.com/monitor/v2.js"
  data-endpoint="/web-monitor-ingest.php"
  data-app-id="my-site"
  data-env="production"
  data-release="2026.12.17"
  defer
></script>
```

When the script loads from the monitor's domain and your site has a Content Security Policy, add the monitor URL to `script-src`. Where to put the tag:

| Platform | Where |
| --- | --- |
| Plain HTML | The `<head>` of the shared header or each page |
| Magento 2 | Admin → **Content → Design → Configuration** → your store view → **HTML Head → Scripts and Style Sheets**, then flush the cache. With Magento's CSP module in enforce mode, allow the monitor domain in `csp_whitelist.xml` (not needed with the Nginx setup) |
| WordPress | The theme's `header.php` before `</head>`, or a "header scripts" plugin |
| React / Vue / Angular SPA | `index.html` (`public/index.html` or the project root for Vite). Client-side route changes are recorded automatically |
| Shopify or other hosted shops | The theme's layout file (`theme.liquid`); a forwarding endpoint needs a server you control, otherwise see the direct option below |

**Direct sending, for internal or test sites only:** skip B1 and point the tag at the monitor with the key, `data-endpoint="https://monitor.example.com/ingest" data-key="<INGEST_KEY>"`. The key is then public, and the CSP needs the monitor in `connect-src` too.

**B3. Script settings** (all optional, as `data-*` attributes; full list in the [integration guide](docs/integration-guide.md#31-script-settings)):

| Attribute | Example | Effect |
| --- | --- | --- |
| `data-consent` | `required` | Send nothing until the site calls `window.WebMonitor.setConsent(true)` |
| `data-sample-rate` | `0.25` | Performance data from one page load in four; errors and live visitors are always sent |
| `data-ignore-errors` | `Loading chunk,/^AbortError/` | Drop matching error messages |
| `data-ignore-urls` | `chat-widget,ads.example.com` | Drop errors from, and timings of, matching scripts and requests |
| `data-trace-origins` | `https://api.example.com` | Also add the `traceparent` header to calls to these origins (their CORS must allow it) |

Report errors you catch yourself with `window.WebMonitor?.captureError(error, { area: "checkout" })`.

#### Path C: Node.js backend

**C1. Copy the kit file** (one file, no dependencies; Node.js 18+, ES modules):

```bash
node kit/install.mjs node ../my-api lib
```

**C2. Set the environment variables:**

```env
WEB_MONITOR_URL=https://monitor.example.com
WEB_MONITOR_KEY=<the monitor's INGEST_KEY>
WEB_MONITOR_APP_ID=my-api
WEB_MONITOR_ENV=production
WEB_MONITOR_RELEASE=<commit hash>
WEB_MONITOR_TRACE_SAMPLE_RATE=1     # optional, 0–1
```

**C3. Wire it into Express:**

```js
import express from "express";
import { errorHandler, flush, log, requestHandler, startWebMonitor, traceUpstream } from "./lib/web-monitor.mjs";

startWebMonitor(); // reads the WEB_MONITOR_* variables; does nothing when WEB_MONITOR_URL is empty

const app = express();
app.use(requestHandler()); // first: one trace per request, named by its route pattern

app.get("/orders/:id", async (req, res) => {
  const order = await traceUpstream("Orders API: get", ORDERS_URL, () =>
    fetch(`${ORDERS_URL}/${req.params.id}`).then((r) => r.json()),
  );
  log.info("Order viewed", { status: order.status });
  res.json(order);
});

app.use(errorHandler()); // after your routes: reports errors passed to next(err) or thrown

const server = app.listen(3000);

// Send the last batch before the process exits.
process.on("SIGTERM", async () => {
  server.close();
  await flush();
  process.exit(0);
});
```

For `node:http`, Fastify, Koa or Hono, wrap each request in `withRequest(req, res, handler)` and call `setRoute("/orders/:id")` once the route is known ([kit README](kit/README.md#4-other-servers)). For server-rendered HTML, put `<meta name="traceparent" content="${traceparent()}">` in the head to link the page's browser errors to the request.

#### Path D: Any other backend over HTTP

Post a JSON array to `<monitor URL>/api/ingest` with the `X-Web-Monitor-Key` header. Batch items and send every few seconds, and never let a failed send affect the app:

```bash
curl -X POST "https://monitor.example.com/api/ingest" \
  -H "Content-Type: application/json" \
  -H "X-Web-Monitor-Key: $WEB_MONITOR_KEY" \
  -d '[{"type":"server-error","appId":"shop-api","env":"production","url":"/orders/:id","ts":1765370000000,
        "data":{"name":"TimeoutError","message":"Payment provider timed out","stack":"...","kind":"request"}}]'
```

Send the route pattern (`/orders/:id`), not the real path, so errors group into one issue. The full format, including traces and logs, is under [`POST /api/ingest`](#post-apiingest).

### Step 3. Readable stack traces (source maps)

Production JavaScript is minified, so browser stacks read like `a1b2.js:1:3070`. Upload the build's source maps and issue pages show the original file, line, function and code.

1. **On the monitor**, set `SOURCEMAP_KEY` (`openssl rand -hex 32`).
2. **Make the build write maps:** Next.js `productionBrowserSourceMaps: true`; Vite `build: { sourcemap: "hidden" }`; webpack `devtool: "hidden-source-map"`.
3. **Use the same release** in the build's upload and in the browser script (`WEB_MONITOR_RELEASE` or `data-release`; on Vercel the kit and the upload both use the deployed commit by default).
4. **Upload after every build** with the script the kit copied into `scripts/` (`node kit/install.mjs scripts ../my-site` copies only that):

```bash
# Next.js
next build && node scripts/upload-sourcemaps.mjs --dir .next/static --url-prefix /_next/static --delete

# Vite (assets served from the site root)
vite build && node scripts/upload-sourcemaps.mjs --dir dist --url-prefix / --delete
```

The script reads `WEB_MONITOR_URL`, `WEB_MONITOR_SOURCEMAP_KEY` (the monitor's `SOURCEMAP_KEY`), the app id and the release from the environment. `--delete` removes the maps after uploading so they are not public. In GitHub Actions, for example:

```yaml
- name: Build and upload source maps
  run: |
    npm ci
    npm run build
    node scripts/upload-sourcemaps.mjs --dir .next/static --url-prefix /_next/static --delete
  env:
    WEB_MONITOR_URL: ${{ vars.WEB_MONITOR_URL }}
    WEB_MONITOR_SOURCEMAP_KEY: ${{ secrets.WEB_MONITOR_SOURCEMAP_KEY }}
    WEB_MONITOR_APP_ID: my-shop
    WEB_MONITOR_RELEASE: ${{ github.sha }}
```

A failed upload only warns, so a monitor outage never blocks a deploy (`--strict` fails the build instead). More in the [kit README](kit/README.md#source-maps).

### Step 4. Alerts

1. Open **Alerts** in the dashboard (signed in with the admin password).
2. Add a channel: **Slack** (an incoming webhook URL), **Email** (set `SMTP_URL` and `ALERT_EMAIL_FROM` on the monitor first) or **Webhook**. Click **Test**.
3. Click **Add recommended rules**: new issue, issue came back, error spike, slow pages and failing upstream call.
4. Set `MONITOR_URL` on the monitor so messages link to the dashboard. On Vercel, also set `CRON_SECRET` and schedule `/api/alerts/check` ([alerts guide](docs/alerts.md#how-checks-run)).

**Deploys.** Report the release the same way everywhere (the commit's first 12 characters is the default on Vercel and Amplify), and add `node scripts/mark-deploy.mjs` at the end of the deploy pipeline. The **Releases** page then compares each release with the previous one, Metrics charts mark each deploy, and the **Bad release** rule alerts on a release with a much higher error rate. Setups for AWS Amplify, GitHub Actions, EC2, Docker and others: [docs/deploys.md](docs/deploys.md).

### Step 5. Team access

- Share `DASHBOARD_PASSWORD` only with people who resolve issues and change alerts.
- Set `DASHBOARD_VIEWER_PASSWORD` for everyone else: they see all pages but cannot change anything.
- Everyone types their name at sign-in; **Activity** lists who resolved issues, changed alerts and signed in.

### Step 6. Check that it works

| Check | How | Expected |
| --- | --- | --- |
| Monitor up | Open `https://<monitor URL>/healthz` | `ok` |
| Browser data | Open the site, browse 2–3 pages, switch to another tab | In DevTools → Network, the ingest request (`/api/web-monitor/ingest` or your endpoint) answers `204` or `202` |
| Dashboard | **Overview** or **Metrics**, range **Last hour**, your environment | Page views and vitals within seconds |
| Browser errors | Run `setTimeout(() => { throw new Error("monitor test") })` in the site's console, then switch tabs | A new issue under **Issues**; an alert if rules are set |
| Server (paths A, C) | Load a page that calls an upstream service | **Traces** lists the request; **Requests** lists the call; `log.info` lines appear under **Logs** |
| Request traces | Make a same-origin request fail | On **Traces**, the request appears under the browser's trace id; open it from the issue or the failed request |
| Source maps | Open the test issue after a deploy with uploaded maps | The stack shows your original file and line |

### Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| No ingest request in the Network tab | Consent not given (`data-consent="required"`), the app id is empty, the tag is missing, or the visit was sampled out |
| Ingest answers `204` but the dashboard stays empty | The forwarding endpoint sends a wrong or no key (it hides the monitor's `401` on purpose); check `WEB_MONITOR_KEY` / `X-Web-Monitor-Key` |
| The script URL returns `503`, `404` or a "Web Monitor is off" comment | `WEB_MONITOR_URL` is empty, is not the bare monitor URL, or the monitor cannot be reached from your server |
| Script blocked in the console (CSP) | Serve the script from your domain (Nginx setup; the Next.js kit does this) or add the monitor URL to `script-src` |
| Browser data arrives, server data does not | Server variables are missing at runtime, or `instrumentation.ts` is not next to `app/` |
| Stacks stay minified | Maps not uploaded for that release, a different release in the upload, or a wrong `--url-prefix` |
| Errors from one bug are split into many issues | The route sent is the real path (`/orders/123`), not the pattern (`/orders/:id`) |

More cases are in the [integration guide](docs/integration-guide.md#7-troubleshooting).

## Project Structure

```text
.
├── app/
│   ├── page.tsx              # Overview dashboard
│   ├── metrics/              # Metrics dashboard (charts and gauges)
│   ├── issues/               # Issues list, issue detail, status actions
│   ├── alerts/               # Alert rules, channels, history; settings actions
│   ├── activity/             # Activity log (who changed what)
│   ├── releases/             # Release health list and release detail
│   ├── api/deploys/route.ts  # Deploy reports from pipelines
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
│   ├── timeline.ts           # Shared chart buckets (Metrics, Logs, Issues)
│   ├── live.ts               # Live visitor count
│   ├── issues.ts             # Issue list, detail and status queries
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
│   ├── deploys.ts            # Deploys: first-seen detection at ingest, pipeline reports
│   ├── releases.ts           # Release stats and comparison (Releases page and bad-release alert)
│   └── auth.ts, session.ts, secrets.ts  # Session cookie (role and name), admin checks, secret comparison
├── components/               # Sidebar (collapsible; state kept in a cookie), page header, filter bar, tables, bar chart, vital cards
│   └── charts/               # Metrics panels: time series (client), gauges, stats, bar gauges, auto-refresh
├── proxy.ts                  # Requires the login cookie on dashboard pages
├── instrumentation.ts        # Alert check timer on long-running servers
├── Dockerfile, docker-compose.yml, .env.template   # Self-hosting (docs/deploy.md)
├── kit/                      # Instrumentation kit copied into monitored apps (kit/README.md)
├── packages/next/            # The kit as an npm package, @deekshithnb/web-monitor, with `npx … init` (packages/next/README.md)
├── src/monitor.ts            # Browser script source
└── tsup.config.ts            # Builds public/monitor/v2.js
```
