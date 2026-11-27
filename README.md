# Web Monitor

Web Monitor is a lightweight frontend observability tool that collects browser performance and runtime telemetry and presents it in a local dashboard.

It is designed to be integrated into any web application by adding a single script tag.

## What It Collects

- Core Web Vitals: LCP, CLS, INP, FCP, and TTFB
- Long main-thread tasks (duration over 50 ms)
- JavaScript and unhandled promise errors
- `console.error` calls
- Fetch/XHR network activity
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
npx tsup
```

This generates `dist/monitor.global.js`.

## Run the Local Monitor

Start the telemetry server and dashboard:

```bash
node server.mjs
```

Open:

- Test page: http://localhost:4000
- Dashboard: http://localhost:4000/dashboard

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

### `GET /api/summary?from=<ms>&to=<ms>`

Returns the computed health summary for the requested Unix timestamp range.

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
- The sample server listens on port `4000`.
- CORS is allowed for all origins in the demo server.
- Metrics are calculated as 75th-percentile values per metric.
- For production use, replace the in-memory store with a database or external telemetry pipeline and add authentication.

## Development Notes

Build in watch mode:

```bash
npx tsup --watch
```

Then start the server in another terminal:

```bash
node server.mjs
```

Rebuild after changing `src/monitor.ts` or `tsup.config.ts`.
