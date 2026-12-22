# Connecting an App to Web Monitor

This guide adds monitoring to a website or backend: browser performance and errors, server errors, and the timing of calls to other services (APIs, databases, CMS, commerce back ends).

| Your app is | Follow |
| --- | --- |
| A Next.js App Router site | [§2 Next.js](#2-nextjs-app-router) (browser and server) |
| Any other website (HTML, React SPA, Vue, …) | [§3 Other websites](#3-other-websites) |
| A Node.js backend (Express, Fastify, …) | [§4 Node.js backends](#4-nodejs-backends) |
| Another language | [§5 Any backend](#5-any-backend-http) |

Then [check that data arrives](#6-check-that-it-works).

> **One app per dashboard, for now.** Lean v1 is built for one site ([ADR-0010](architecture/decisions/0010-lean-v1-scope.md)). Every app's data is stored with its app ID, but the dashboard does not filter by app yet, so a second app's numbers are mixed into the same Overview. Before connecting a second production app, either run a second web-monitor deployment with its own database (`MONGODB_DB`), or add an app filter to the dashboard first.

## 1. Before you start

Each project runs its own web-monitor. If yours is not running yet, deploy it first with the [deploy guide](deploy.md). You need from that deployment:

| Value | Where it comes from |
| --- | --- |
| Monitor URL | The deployment's address, for example `https://web-monitor-iota.vercel.app`. No path at the end |
| Ingest key | The deployment's `INGEST_KEY` environment variable. Treat it like a password |

Choose for your app:

| Value | Rules |
| --- | --- |
| App ID | Short and stable, for example `shop-frontend`. Up to 100 characters |
| Environment | `production`, `staging`, `development`, … Shown as a filter on the dashboard |
| Release | Optional. A version or commit hash, shown next to errors |

**Keep the ingest key on the server.** Anyone with the key can write data to the monitor. The integrations below send browser data through your own server, which adds the key, so the key never appears in page source. This also keeps your Content-Security-Policy unchanged, because the browser talks only to your own domain.

**Privacy.** The monitor removes emails, card numbers, auth tokens and URL query strings before storing anything. Still, load the browser script only after the visitor allows analytics cookies if your site has a consent banner.

## 2. Next.js (App Router)

Use the **Next.js kit** in [`kit/nextjs`](../kit/nextjs): ready-made files you copy into your project. It covers the browser script, server errors, request traces, logs, calls to other services, and links from browser errors to their server trace. Setup takes about 5 minutes; the steps are in the [kit README](../kit/README.md#nextjs):

1. Run `node kit/install.mjs nextjs ../my-shop --url <monitor URL> --key <ingest key> --app my-shop`. It copies the files (never overwriting one), installs three OpenTelemetry packages, writes `.env.local`, adds `<WebMonitorScript />` to the root layout, and lists anything left to do.
2. Set `WEB_MONITOR_URL`, `WEB_MONITOR_KEY` and `WEB_MONITOR_APP_ID` on your host for production.
3. Optionally render `<TraceMeta />` in per-request pages.

Then use `log`, `traceUpstream` and `recordServerError` from `lib/web-monitor/server.ts` in your code.

**How the pieces fit.** The browser loads the script from `/api/web-monitor/monitor.js` and sends batches to `/api/web-monitor/ingest`, both on your own domain. A route handler forwards them to the monitor and adds the ingest key, so the key never appears in page source and your Content-Security-Policy needs only `'self'`. On the server, `instrumentation.ts` starts a background sender and registers an OpenTelemetry tracer. Next.js then records a span for every request, render step and `fetch`, and the kit sends them to the monitor in batches. Request and render errors are reported through `onRequestError` with their route pattern and trace id.

**Sites connected before the kit** keep working unchanged: their monitoring files are an earlier copy of the same code. To update one, compare it with the kit and copy the differences.

**Busy sites.** Every request becomes a trace of roughly 3–10 spans. If storage fills up, set `WEB_MONITOR_TRACE_SAMPLE_RATE` (for example `0.1` records one request in ten). Errors are always sent; only errors from recorded requests link to a trace.

### 2.1 Hosting notes

- **Vercel, Netlify, Node server:** environment variables are available at runtime; nothing extra.
- **Serverless platforms** (Vercel functions, Amplify compute, Lambda) may pause the process right after a response. Spans and errors are sent every 2 seconds, so the last batch can arrive late (on the next request) or be lost when the instance shuts down.
- **AWS Amplify:** console variables reach the build but not the running server. Write the server variables into `.env.production` in `amplify.yml`'s build phase, before `npm run build`:

  ```yaml
  - env | grep -e ^WEB_MONITOR_ >> .env.production
  ```

## 3. Other websites

Any site can load the script with one tag. Two options:

**Recommended: through your own server.** Add a server route at `/web-monitor/ingest` on your domain that forwards the request body to `<monitor URL>/ingest` with the header `X-Web-Monitor-Key: <ingest key>` (the logic of the kit's [`app/api/web-monitor/ingest/route.ts`](../kit/nextjs/app/api/web-monitor/ingest/route.ts) in your server's language). Then:

```html
<script
  src="https://web-monitor-iota.vercel.app/monitor/v2.js"
  data-endpoint="/web-monitor/ingest"
  data-app-id="shop-frontend"
  data-env="production"
  data-release="1.4.2"
  defer
></script>
```

If your CSP lists script sources, add the monitor URL to `script-src`, or proxy `/monitor/v2.js` through your server too.

The path carries the script's major version. `/monitor/v2.js` keeps working the same way when the monitor is updated; a future version with breaking changes gets a new path. `/monitor.js` (used by sites connected before v2) serves the v2 script.

**Direct, for internal or test sites only:** point `data-endpoint` at `https://<monitor URL>/ingest` and add `data-key="<ingest key>"`. The key is then visible in page source, so anyone could send fake data. Your CSP needs the monitor URL in both `script-src` and `connect-src`.

The script collects web vitals (LCP, CLS, INP, FCP, TTFB), long tasks, JavaScript errors, `console.error`, failed and slow `fetch`/XHR calls, page views including client-side route changes, and clicks (which element, never what was typed), all tagged with a session id ([§3.3](#33-sessions)). It sends batches every 5 seconds, every 10 events, and when the tab is hidden. While a tab is visible it also sends a small ping every 60 seconds (only the session id and page, nothing stored as telemetry), so the home page can show how many people are on the site right now. Pings follow consent but not sampling, so every visitor is counted.

### 3.1 Script settings

Every setting is an attribute on the script tag. The same attributes work on a plain `<script>` tag and on `next/script`.

| Attribute | Default | Purpose |
| --- | --- | --- |
| `data-app-id` | `unknown` | Your app ID |
| `data-env` | none | Environment |
| `data-release` | none | Release, used by the dashboard's release filter |
| `data-endpoint` | `<monitor URL>/ingest` | Where batches are sent; may be relative (`/web-monitor/ingest`) |
| `data-key` | none | Ingest key, only for direct sending (see above) |
| `data-sample-rate` | `1` | Share of sessions that send performance data and journeys (vitals, page views, clicks, long tasks, requests), from `0` to `1`. `0.25` keeps one session in four |
| `data-error-sample-rate` | `1` | Share of page loads that send errors. Keep at `1` unless errors alone fill the storage |
| `data-ignore-errors` | none | Comma-separated error messages to drop. Plain text matches anywhere in the message, ignoring case; `/…/` is a regular expression, for example `/^Loading chunk \d+ failed/` |
| `data-ignore-urls` | none | Comma-separated text or `/…/` patterns. Errors from matching script URLs and requests to matching URLs are dropped, for example a chat widget or ad scripts |
| `data-consent` | none | `required`: collect in memory but send nothing until the site calls `WebMonitor.setConsent(true)` |
| `data-capture-console` | `true` | `false`: don't report `console.error` calls |
| `data-capture-network` | `true` | `false`: don't time `fetch`/XHR calls |
| `data-ignore-bots` | `true` | `false`: also monitor crawlers, headless browsers and page-speed tools |
| `data-sessions` | `true` | `false`: no session id and no clicks ([§3.3](#33-sessions)) |
| `data-click-text` | `true` | `false`: clicks record the element only (`button#checkout`), not its label (“Place order”) |
| `data-trace-requests` | `true` | `false`: no `traceparent` header on the site's own `fetch`/XHR calls ([§3.5](#35-request-traces)) |
| `data-trace-origins` | none | Comma-separated other origins that should also get the header, e.g. `https://api.example.com`. Their CORS settings must allow the `traceparent` header |

**Always filtered**, so they don't fill the Issues page:

- errors the site cannot fix: `Script error.` (a cross-origin script that hides its details), `ResizeObserver loop` warnings, errors thrown by browser extensions and some in-app browsers;
- repeats: the same message at most 5 times per page load, and at most 50 errors per page load;
- requests the page cancelled itself (`AbortController`, aborted XHR) are not counted as failures;
- the script's own sends, and Next.js development-overlay requests.

Sampling is decided once per session (or per page load when sessions are off), so a visitor's journey is either recorded whole or not at all. Errors follow `data-error-sample-rate` separately.

### 3.2 Consent

If the site has a consent banner, either load the script only after consent (as the kit does when you render `<WebMonitorScript />` conditionally), or load it straight away with `data-consent="required"` (`<WebMonitorScript consent="required" />` in the Next.js kit) and tell it the visitor's choice:

```js
// When the visitor accepts analytics cookies:
window.WebMonitor?.setConsent(true);
// When they decline (drops what was collected and stops):
window.WebMonitor?.setConsent(false);
```

Until consent is given, data is kept in memory only (up to 200 items) and is lost if the visitor leaves. The script does not remember the choice; call `setConsent` on each page load, as your consent tool already knows it.

### 3.3 Sessions

A session is one visitor's activity until 30 minutes pass without any. The script gives it a random id, kept in `localStorage` so it continues across pages and tabs of the site, and adds it to everything it sends. The id is not linked to who the visitor is. With `data-consent="required"` nothing is written to `localStorage` before `setConsent(true)`; until then the id lives only in the page.

The monitor's **Sessions** page lists sessions with their pages, clicks and errors, and each session opens as a timeline: page views, clicks, failed requests, poor vitals and errors in order. On an issue, each occurrence shows **Before this error** (the visitor's last steps) and links to its session.

**What a click records:** the element (`button#add.btn[data-testid="add-to-cart"]`: tag, id, two class names, `data-testid` or `name`), its label (the `aria-label`, or the visible text of a link or button, up to 40 characters), and a link's path without its query string. It never records what was typed: a click on a text field records only `input#search[name="q"]`. Ids and class names that look generated (CSS modules, styled-components) are left out. Clicking the same element 3 or more times within a second each is marked as **rage clicks**, a sign something did not respond.

To keep labels out of the data for part of a page (for example a greeting with the visitor's name), add `data-monitor-private` to an element: clicks inside it record the element only. `data-click-text="false"` does this for the whole site, and `data-sessions="false"` turns sessions and clicks off.

**Storage.** Clicks add roughly one document per click (at most 200 per page). Busy sites can lower `data-sample-rate`, which records that share of sessions; errors still carry their last 20 steps as breadcrumbs.

### 3.4 JavaScript API

The script defines `window.WebMonitor`:

| Call | Purpose |
| --- | --- |
| `WebMonitor.captureError(error, extra?)` | Reports an error the site caught itself, for example in a `try/catch` that shows a fallback. `extra` is an object stored with it (scrubbed like everything else) |
| `WebMonitor.setConsent(granted)` | See §3.2 |
| `WebMonitor.flush()` | Sends collected data now instead of waiting up to 5 seconds |
| `WebMonitor.VERSION` | Script version, for example `2.0.0` |

Use optional chaining (`window.WebMonitor?.captureError(err)`) so the page works when the script is blocked or not loaded.

**Trace link on other servers.** Any server that traces requests with W3C Trace Context can render `<meta name="traceparent" content="00-<trace id>-<span id>-01">` in the page, as `<TraceMeta />` does. Browser errors on that page then link to the trace.

### 3.5 Request traces

The page's own `fetch` and XHR calls (same origin, plus `data-trace-origins`) get a W3C `traceparent` header with a new trace id. A server with the kit continues that trace, so on the monitor a failed request in a session timeline or in **Before this error** links straight to the server trace behind it, including its Magento or API calls. Calls to other sites never get the header: an unknown header makes the browser ask the other site for CORS permission, which can break the call. Calls that already carry a `traceparent` are left alone. The server's own sample rate (`WEB_MONITOR_TRACE_SAMPLE_RATE`) still decides which of these requests are traced.

### 3.6 Slow files

Images, stylesheets, scripts and fonts that took at least 1 second or are larger than 500 KB are reported, at most 5 per page view, with their path (no query string), kind, time, size and whether they blocked rendering (Chromium only). Other sites' files report a size only if they send `Timing-Allow-Origin`. They show on the route page of **Performance** and in the **Metrics** dashboard. `data-ignore-urls` also drops matching files.

## 4. Node.js backends

Use the **Node.js kit** in [`kit/node`](../kit/node): one file with no dependencies for Express, Connect or plain `node:http` servers. Steps are in the [kit README](../kit/README.md#nodejs-express-connect-nodehttp).

```js
import { errorHandler, requestHandler, startWebMonitor } from "./lib/web-monitor.mjs";

startWebMonitor();               // reads WEB_MONITOR_URL, WEB_MONITOR_KEY, WEB_MONITOR_APP_ID, …
app.use(requestHandler());       // before your routes: one trace per request
// … routes …
app.use(errorHandler());         // after your routes: reports errors passed to next(err)
```

Each request becomes a trace named by its route pattern (`GET /orders/:id`), so requests for different ids are grouped. `traceUpstream()` times calls to other services, `log.info/warn/error` sends log lines linked to the request, and `traceparent()` gives the value for a `<meta name="traceparent">` tag in server-rendered HTML. An incoming `traceparent` header is continued, so a request passed on from another traced service stays in the same trace.

## 4.1 Readable browser stack traces (source maps)

Minified browser stacks become readable once the build uploads its source maps: set `SOURCEMAP_KEY` on the monitor, turn on browser source maps in the build, and run `scripts/upload-sourcemaps.mjs` after it with the same release the browser script reports. Steps and examples for Next.js and Vite: [kit README, Source maps](../kit/README.md#source-maps).

## 5. Any backend (HTTP)

Send a JSON array to `POST <monitor URL>/api/ingest` with the header `X-Web-Monitor-Key`. Batch items and send every few seconds rather than one request per event, and never let a failed send affect your app.

```bash
curl -X POST "https://web-monitor-iota.vercel.app/api/ingest" \
  -H "Content-Type: application/json" \
  -H "X-Web-Monitor-Key: $INGEST_KEY" \
  -d '[{"type":"server-error","appId":"shop-api","env":"production","url":"/orders/:id","ts":1765370000000,
        "data":{"name":"TimeoutError","message":"Payment provider timed out","stack":"...","kind":"request"}}]'
```

| `type` | `data` fields |
| --- | --- |
| `server-error` | `name`, `message`, `stack`, `kind`, `method`, `routePath` |
| `server-span` | `name`, `host`, `durationMs`, `ok`, `status`, `reason`, `message` |

`ts` is milliseconds since 1970 (UTC). Responses: `202` stored, `401` wrong key, `400` not JSON, `413` body over 1 MB, `503` storage unavailable. The full format, including traces and logs, is in the [README](../README.md#post-apiingest).

## 6. Check that it works

1. **Monitor reachable:** `https://<monitor URL>/healthz` returns `ok`.
2. **Key correct:** the `curl` command in §5 with your key returns `202` (a wrong key returns `401`).
3. **Browser data:** open your site, accept analytics cookies, browse two or three pages, then switch tabs (this sends the batch). In the browser's developer tools → Network, a request to `/api/web-monitor/ingest` (or your endpoint) returns `204` or `202`.
4. **Dashboard:** open the monitor, choose **Last hour** and your environment. Page views and vitals appear within a few seconds of the batch being sent.
5. **Server data:** trigger a request that calls an upstream service; it appears under **Slowest upstream calls** within a few seconds.
6. **Traces:** open **Traces**; each server request is listed. Open one to see its timeline: the request, its render, and each wrapped call with the `fetch` beneath it.
7. **Performance and Requests:** after a few page views, **Performance** lists your routes with their vitals, and **Requests** lists each wrapped call with its failure rate and p95.
8. **Logs:** call `log.info("monitor check")` in a page or route, load it, and open **Logs**. The line appears within a few seconds; expand it and use **Open the request trace**.

## 7. Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| Nothing in the browser Network tab | The visitor has not allowed analytics, `WEB_MONITOR_APP_ID` is empty, or the script was added with a plain `<script>` tag in a client component |
| `/api/web-monitor/monitor.js` returns `503`, `404` or a "Web Monitor is off" comment | `WEB_MONITOR_URL` is empty, is not the bare monitor URL, or the monitor cannot be reached from your server |
| An expected browser error is missing | It matches a `data-ignore-errors` or `data-ignore-urls` rule or a built-in filter (§3.1), the page load was sampled out (`data-error-sample-rate`), the message already appeared 5 times on that page, or consent is still pending |
| Few or no page views from test tools | Headless browsers and page-speed tools are skipped; add `data-ignore-bots="false"` while testing with them |
| Browser stacks stay minified | No maps uploaded for that release, the release in the upload differs from the one the browser script reports, or `--url-prefix` does not match the URL path the scripts are served at (compare a stack frame's path with `upload-sourcemaps --dry-run`) |
| Browser errors have no **Open the request trace** link | The page has no `traceparent` meta tag (`<TraceMeta />`, kit step 3), the request was not sampled, or the error happened after a client-side route change |
| Ingest requests succeed but the dashboard stays empty | The forwarding route sends no key or a wrong one (the monitor answers `401`, which the route hides on purpose). Check `WEB_MONITOR_KEY` on the server |
| Browser data arrives, server data does not | Server environment variables are missing at runtime (see Amplify in §2.1), or `instrumentation.ts` is not next to `app/` (the project root, or `src/` when the app uses one) |
| CSP errors in the browser console | The script or endpoint is not on your own domain; use the forwarding setup or add the monitor URL to the CSP |
| Monitor returns `503` | The monitor's `INGEST_KEY`, `DASHBOARD_PASSWORD` or `MONGODB_URI` is not set, or MongoDB is unreachable |
| Traces page stays empty | The OpenTelemetry packages are not installed, `startTracing()` is not called in `register()`, or `WEB_MONITOR_TRACE_SAMPLE_RATE` is `0`. Tracing never runs during `next build` |
| Logs page stays empty | `startWebMonitor()` is not called in `register()`, or the log is written in the Edge runtime (only the Node.js runtime sends logs) |
| A log line has no **Open the request trace** link | Tracing is off, the request was not sampled, or the line was written outside a request (at startup or in a timer) |
| A trace shows the request but no upstream calls | The calls are not wrapped in `traceUpstream()`, or they run outside the request (for example in a background job) |
| Errors from different pages are not grouped | The `url` or `routePath` sent is the real path with ids; send the route pattern instead |
