# Web Monitor

Web Monitor is a lightweight, self-hosted observability tool. It collects browser real-user monitoring (RUM) data and server-side errors and upstream call timings from a web application, and presents them in one dashboard.

## What It Collects

**Browser** (`dist/monitor.global.js`, one script tag):

- Core Web Vitals: LCP, CLS, INP, FCP, and TTFB, with attribution data for suggested fixes
- Long main-thread tasks (duration over 50 ms)
- JavaScript errors, unhandled promise rejections, and `console.error` calls
- Fetch and XMLHttpRequest network activity (query strings are never sent)
- Page views and client-side SPA route changes

**Server** (any backend that posts events; see [Server Events](#server-events)):

- Unhandled request and render errors (`server-error`)
- Upstream call timings and failures, e.g. Magento GraphQL (`server-span`)

The dashboard shows an overall health score, 75th-percentile vitals, blocking time, client and server errors, the slowest upstream calls, top URLs, recent errors and network calls, and improvement suggestions. It can be filtered by app, environment and time range.

## Requirements

- Node.js 20.12 or newer
- npm
- Optional: MongoDB (for example a free MongoDB Atlas M0 cluster)

## Setup

```bash
npm install
npm run build
cp .env.example .env
npm start
```

Open the dashboard at http://localhost:4000 (also served at `/dashboard`).

## Configuration

Settings come from environment variables or a `.env` file (see [.env.example](.env.example)). Real environment variables override `.env`.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `4000` | HTTP port |
| `MONGODB_URI` | empty | MongoDB connection string. Empty keeps events in memory (lost on restart, latest 10,000 kept) |
| `MONGODB_DB` | `web_monitor` | Database name |
| `RETENTION_DAYS` | `14` | Events older than this are deleted automatically (TTL index) |
| `INGEST_KEY` | empty | Shared secret required on `/ingest`. Empty accepts any sender (local only) |
| `DASHBOARD_USER` / `DASHBOARD_PASSWORD` | `admin` / empty | Basic-auth login for the dashboard and `/api/summary`. Empty password = no login |

The startup log shows which storage, ingest key and login settings are active.

### MongoDB

With `MONGODB_URI` set, events go to the `events` collection with these indexes:

- `{ appId, env, ts }` and `{ ts }` for dashboard queries
- a TTL index on `at` (a Date copy of `ts`) that removes events after `RETENTION_DAYS`

On Atlas, add the server's IP to the cluster's network access list. At roughly 0.3–2 KB per event, the free 512 MB tier holds a few hundred thousand events; lower `RETENTION_DAYS` if it fills up.

## Privacy

Every event is scrubbed on the server before it is stored, whatever sent it:

- Query strings and fragments are removed from `url`, `target`, `filename` and `referrer` fields
- Email addresses become `[email]`
- Card-like numbers that pass a Luhn check become `[card]`
- `Bearer` / `Basic` tokens become `[token]`
- Strings are capped at 2,000 characters and nested data at 5 levels

The browser script also strips query strings from network targets before sending. Session replay is not collected.

## Integrate with a Website

```html
<script
  src="https://monitor.example.com/monitor.js"
  data-endpoint="https://monitor.example.com/ingest"
  data-app-id="my-website"
  data-env="production"
  data-release="1.4.2"
  data-key="<INGEST_KEY>"
  defer
></script>
```

| Attribute | Purpose |
| --- | --- |
| `data-endpoint` | URL that receives telemetry batches. May be relative, e.g. `/api/web-monitor/ingest` |
| `data-app-id` | Identifies the application |
| `data-env` | Environment shown and filterable on the dashboard |
| `data-release` | Release or commit, shown next to errors |
| `data-key` | Ingest key for direct cross-origin sending. Visible to anyone, so prefer a same-origin proxy that adds the key on the server (see below) |

Telemetry is sent as `text/plain` JSON, so cross-origin requests need no CORS preflight. The script initialises only once, even if included twice.

## Next.js Integration

Sites with a Content-Security-Policy usually allow only `'self'` plus listed hosts. Serving everything through the site's own origin avoids CSP changes and keeps the ingest key off the browser:

1. **Script:** rewrite `/api/web-monitor/monitor.js` to `${WEB_MONITOR_URL}/monitor.js` in `next.config.ts`.
2. **Ingest:** a route handler at `app/api/web-monitor/ingest/route.ts` forwards the body to `${WEB_MONITOR_URL}/ingest` with the `X-Web-Monitor-Key` header.
3. **Mount once** with `next/script` (`strategy="afterInteractive"`), after analytics consent, with `data-endpoint="/api/web-monitor/ingest"`.
4. **Server:** `instrumentation.ts` starts a background sender in `register()` and reports `onRequestError`; upstream helpers record `server-span` events.

Only a raw `<script>` tag in server-rendered HTML runs in Next.js; one added from a client component never executes, so use `next/script`.

With `cacheComponents`, reading the current time during a prerender is an error. Server senders should record durations with `performance.now()` and stamp `ts` only when sending, outside the request.

## API

### `POST /ingest`

Accepts one event, an array of events, or `{ "key": "...", "events": [...] }`. Requires `INGEST_KEY` (header `X-Web-Monitor-Key` or the `key` field) when set. Bodies over 1 MB are rejected with `413`; at most 500 events per batch are stored.

```json
[
  {
    "type": "pageview",
    "appId": "my-website",
    "env": "production",
    "release": "1.4.2",
    "url": "/checkout",
    "ts": 1730000000000,
    "data": { "referrer": "https://example.com/cart" }
  }
]
```

The browser script flushes when 10 events are pending, every 5 seconds, and when the page is hidden.

### `GET /api/summary?from=<ms>&to=<ms>&appId=<id>&env=<env>`

Returns the computed summary for the time range, optionally filtered by `appId` and `env` (default `all` for both). Requires the dashboard login when set.

### `GET /healthz`

Returns `ok`; useful for load balancer or uptime checks.

## Event Types

| Type | Sent by | Description |
| --- | --- | --- |
| `vital` | Browser | Web-vitals metric and attribution |
| `longtask` | Browser | Long main-thread task |
| `error` | Browser | Window, console, or promise error |
| `network` | Browser | Fetch/XHR status, failure, and duration |
| `pageview` | Browser | Initial and SPA route page views |
| `server-error` | Server | `data`: `message`, `name`, `stack`, `digest`, `kind`, `method`, `routePath`, `routeType` |
| `server-span` | Server | `data`: `name`, `host`, `durationMs`, `ok`, `status`, `reason`, `message` |

### Server Events

Any backend can report by posting `server-error` and `server-span` events to `/ingest` with the `X-Web-Monitor-Key` header. Use the request path as `url` for errors and a readable call name (e.g. `"GraphQL request: getCart"`) as `data.name` for spans; the dashboard groups spans by name.

## Project Structure

```text
.
├── src/monitor.ts      # Browser telemetry script
├── server.mjs          # HTTP server: ingest, auth, dashboard routes
├── lib/store.mjs       # MongoDB and in-memory storage
├── lib/summary.mjs     # Health score, vitals, server summary, suggestions
├── lib/scrub.mjs       # Personal-data scrubbing
├── lib/dashboard.mjs   # Dashboard HTML
├── tsup.config.ts      # Browser bundle configuration
├── dist/               # Generated monitor.global.js bundle
└── .env.example
```

## Current Limitations

- Serve the monitor over HTTPS in production (for example behind Caddy or a load balancer); browsers block `http://` calls from `https://` pages unless they are proxied through the site.
- The summary is computed from up to 50,000 events per request; very busy apps need pre-aggregation.
- Browser and server events are not yet linked by trace IDs.
- No session replay.

## Development

```bash
npm run dev   # rebuild the browser script on change
npm start     # in another terminal
```

Rebuild after changing `src/monitor.ts` or `tsup.config.ts`.
