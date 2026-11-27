# Web Monitor

Web Monitor is a lightweight frontend observability tool that collects browser performance and runtime telemetry and presents it in a local dashboard.

It is designed to be integrated into any web application by adding a single script tag.

## What It Collects

- Core Web Vitals: LCP, CLS, INP, FCP, and TTFB
- Long main-thread tasks (duration over 50 ms)
- JavaScript and unhandled promise errors
- `console.error` calls
- Fetch and XMLHttpRequest network activity
- Page views and client-side SPA route changes
- Web-vitals attribution data for suggested fixes

The dashboard shows an overall health score, 75th-percentile vital metrics, blocking time, client errors, top URLs, recent errors, network calls, and improvement suggestions.

## Requirements

- Node.js 20 or newer
- npm

## Installation

```bash
npm install
```

Build the browser monitoring script:

```bash
npm run build
```

This generates `dist/monitor.global.js`.

## Run the Local Monitor

Start the telemetry server and dashboard:

```bash
npm start
```

Open the dashboard at http://localhost:4000 (also served at `/dashboard`). Set `PORT` to use a different port.

The dashboard refreshes every 2.5 seconds and supports preset or custom time ranges.

## Integrate with an Existing Website

Add this script to the page before the closing `</body>` tag:

```html
<script
  src="http://localhost:4000/monitor.js"
  data-endpoint="http://localhost:4000/ingest"
  data-app-id="my-website"
  defer
></script>
```

The script uses:

- `data-endpoint` — URL that receives telemetry batches
- `data-app-id` — identifier used to distinguish applications or environments

For a deployed website, host `dist/monitor.global.js` on a CDN or static server, then configure the endpoint to point to your ingestion API.

## Example Integration

```html
<script
  src="/assets/monitor.global.js"
  data-endpoint="https://monitor.example.com/ingest"
  data-app-id="store-production"
  defer
></script>
```

The monitoring script can also be included by a server-side template or injected by a tag manager. It must run in a browser context.

`data-endpoint` may be relative (for example `/web-monitor/ingest`). Telemetry is sent as `text/plain` JSON, so cross-origin requests need no CORS preflight.

## Next.js Integration

Sites that send a Content-Security-Policy (CSP) header usually block `http://localhost:4000` in both `script-src` and `connect-src`, and `upgrade-insecure-requests` rewrites `http://` requests to `https://`. When that happens, nothing reaches the dashboard. The simplest fix is to serve everything from the site's own origin, so `'self'` covers it and no CSP change is needed:

1. Copy the bundle into the Next.js app's `public/` folder (rebuild and re-copy after changes):

   ```bash
   cp dist/monitor.global.js ../my-next-app/public/js/web-monitor.js
   ```

2. Proxy the ingest endpoint in `next.config.ts`:

   ```ts
   async rewrites() {
     return [
       {
         source: "/web-monitor/ingest",
         destination: `${process.env.WEB_MONITOR_URL ?? "http://localhost:4000"}/ingest`,
       },
     ];
   },
   ```

3. Load the script once from the root layout (or a shared scripts component):

   ```tsx
   import Script from "next/script";

   <Script
     src="/js/web-monitor.js"
     data-endpoint="/web-monitor/ingest"
     data-app-id="my-next-app-local"
     strategy="afterInteractive"
   />
   ```

Alternatively, keep loading from port 4000 and add `http://localhost:4000` to both `script-src` and `connect-src`. Note that Next.js only runs a raw `<script>` tag that is in the server-rendered HTML; one added by a client component never executes, so use `next/script`.

## API

### `POST /ingest`

Accepts one event or an array of telemetry events.

Example batch:

```json
[
  {
    "type": "pageview",
    "appId": "my-website",
    "url": "/checkout",
    "ts": 1730000000000,
    "data": {
      "referrer": "https://example.com/cart"
    }
  }
]
```

The collector flushes queued events when 10 events are pending, every 5 seconds, or when the page becomes hidden.

### `GET /api/summary?from=<ms>&to=<ms>&appId=<id>`

Returns the computed health summary for the requested Unix timestamp range, optionally filtered to one `appId` (default `all`).

Example:

```bash
curl "http://localhost:4000/api/summary?from=1730000000000&to=1730003600000"
```

## Event Types

| Type       | Description                        |
| ---------- | ---------------------------------- |
| `vital`    | Web-vitals metric and attribution  |
| `longtask` | Browser long-task observation      |
| `error`    | Window, console, or promise error  |
| `network`  | Fetch status, failure, or duration |
| `pageview` | Initial and SPA route page views   |

## Project Structure

```text
.
├── src/monitor.ts    # Browser telemetry script
├── server.mjs        # In-memory ingestion server and dashboard
├── tsup.config.ts    # Browser bundle configuration
├── dist/             # Generated monitor.global.js bundle
└── package.json
```

## Current Limitations

- Telemetry is stored in memory and is cleared when the server restarts.
- The sample server listens on port `4000` by default.
- `/ingest` accepts bodies up to 1 MB and keeps the latest 10,000 valid events.
- CORS is allowed for all origins in the demo server.
- Metrics are calculated as 75th-percentile values per metric.
- For production use, replace the in-memory store with a database or external telemetry pipeline and add authentication.

## Development Notes

Build in watch mode:

```bash
npm run dev
```

Then start the server in another terminal:

```bash
npm start
```

Rebuild after changing `src/monitor.ts` or `tsup.config.ts`.
