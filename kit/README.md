# Web Monitor Instrumentation Kit

Files you copy into your own project so its server reports errors, request traces, logs and calls to other services to your web monitor. The browser side is one script tag (see the [integration guide](../docs/integration-guide.md#3-other-websites)); the Next.js kit includes it.

| Your project | Folder | What it reports |
| --- | --- | --- |
| Next.js (App Router, Node.js runtime) | [`nextjs/`](nextjs) | Browser script, server errors, request traces (via OpenTelemetry), logs, upstream calls, browser-error-to-trace link |
| Node.js server (Express, Connect, `node:http`) | [`node/`](node) | Server errors, request traces, logs, upstream calls, browser-error-to-trace link. No dependencies |
| Any site's build pipeline | [`scripts/`](scripts) | Source map upload, for readable browser stack traces ([below](#source-maps)); deploy reports for release health ([below](#deploy-reports)) |

Before you start you need a running monitor ([deploy guide](../docs/deploy.md)), its URL, and its `INGEST_KEY`.

Copy the files with the install script (it never overwrites a file; it lists the ones that already exist so you can merge them by hand):

```bash
node kit/install.mjs nextjs ../my-shop --url https://monitor.example.com --key <INGEST_KEY> --app my-shop
node kit/install.mjs node ../my-api lib
node kit/install.mjs scripts ../my-site      # only the source map upload script
```

The files are yours after copying: change them as you like. When the monitor gets a newer kit, compare and copy again.

## Next.js

**Simplest: the npm package.** In the Next.js project, `npx @deekshithnb/web-monitor init` installs [`@deekshithnb/web-monitor`](../packages/next/README.md), built from these same files, and adds one-line `instrumentation.ts` and route files plus `<WebMonitor />` in the layout. Nothing is copied, and updates are `npm update`. The steps below copy the files instead, for projects that want to change them.

About 5 minutes. Tested with Next.js 16 (with a `src/` folder and `cacheComponents`, and without them). Imports below use the `@/` alias that `create-next-app` sets up; use relative paths if your project has none.

### 1. Run the install command

```bash
node kit/install.mjs nextjs ../my-shop --url https://monitor.example.com --key <INGEST_KEY> --app my-shop
```

It does the whole setup and lists anything it could not do under **Still to do**:

- **Copies the kit files** (into `src/` when the project has one). It never overwrites a file: a file you already have with different content is listed for you to merge; files identical to the kit's are skipped quietly, so running it again is safe.
- **Installs** `@opentelemetry/api`, `@opentelemetry/sdk-trace` and `@opentelemetry/context-async-hooks` with the project's package manager (npm, pnpm, yarn or bun). Next.js creates the request, render and `fetch` spans itself once a tracer is registered.
- **Writes `.env.local`** with `WEB_MONITOR_URL`, `WEB_MONITOR_KEY`, `WEB_MONITOR_APP_ID` and `WEB_MONITOR_ENV`, only those not set yet, and makes sure git ignores the file. Without `--url`, `--key` and `--app` they are added empty for you to fill in, which keeps the key out of your shell history.
- **Adds `<WebMonitorScript />`** just before `</body>` in the root layout, with its import. If the layout has an unusual shape it leaves it and tells you.
- **Checks** `proxy.ts` / `middleware.ts` (they must let `/api/web-monitor/*` through when they require sign-in or rewrite `/api/*`) and an existing `instrumentation.ts` (merge the kit's `register()` and `onRequestError` into it). It never edits these.

Other flags: `--env production`, and `--no-install`, `--no-env`, `--no-layout` to skip a step.

| File | Purpose |
| --- | --- |
| `instrumentation.ts` | Starts the monitor and tracing; reports request and render errors |
| `lib/web-monitor/server.ts` | Sender, `recordServerError`, `log`, `traceUpstream`, `currentTraceparent` |
| `lib/web-monitor/tracing.ts` | Registers OpenTelemetry, continues incoming `traceparent` headers, sends request traces |
| `lib/web-monitor/settings.ts` | Reads the `WEB_MONITOR_*` settings |
| `lib/web-monitor/WebMonitorScript.tsx` | The browser script tag |
| `lib/web-monitor/TraceMeta.tsx` | Links browser errors on a page to the request that rendered it |
| `app/api/web-monitor/monitor.js/route.ts` | Serves the browser script from your domain (fetched from the monitor, kept 5 minutes) |
| `app/api/web-monitor/ingest/route.ts` | Forwards browser data to the monitor and adds the key |

### 2. Set the variables on your host

The same values as in `.env.local`, for production:

```env
WEB_MONITOR_URL=https://monitor.example.com       # empty = monitoring off
WEB_MONITOR_KEY=                                  # the monitor's INGEST_KEY; server only
WEB_MONITOR_APP_ID=my-shop                        # empty = no browser script
WEB_MONITOR_ENV=production                        # optional; defaults to NODE_ENV
WEB_MONITOR_RELEASE=                              # optional; on Vercel defaults to the deployed commit
WEB_MONITOR_TRACE_SAMPLE_RATE=                    # optional, 0–1 share of requests traced; default 1
WEB_MONITOR_CAPTURE_CONSOLE=                      # optional; false = don't send server console.warn/error
```

`WEB_MONITOR_KEY` must not start with `NEXT_PUBLIC_`, or Next.js puts it in the browser bundle. The settings are read on the server, so the app id, environment and release need no `NEXT_PUBLIC_` prefix either; the `NEXT_PUBLIC_WEB_MONITOR_*` names of earlier kit versions still work.

That's the setup. The steps below are optional.

**Script options.** `<WebMonitorScript />` takes `consent`, `sampleRate`, `ignoreErrors`, `ignoreUrls`, `traceRequests`, `traceOrigins` and `nonce` (see [script settings](../docs/integration-guide.md#31-script-settings)). With a consent banner, either render it only after the visitor accepts, or render `<WebMonitorScript consent="required" />` always and call `window.WebMonitor?.setConsent(true)` when they accept.

**Earlier kit versions** used a rewrite in `next.config.ts` for `/api/web-monitor/monitor.js`. It can stay (the new route takes over the same path) or be removed.

### 3. Link browser errors to the server trace (optional)

In pages whose errors you want to trace back to the server request:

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

A browser error on that page then shows **Open the request trace** in the monitor. Requests the page makes later need nothing extra: the browser script adds a `traceparent` header to the site's own `fetch` and XHR calls, and the kit continues that trace (see the [integration guide](../docs/integration-guide.md#34-request-traces)). `TraceMeta` reads the current request (`connection()`), so that part of the page renders per request; with `cacheComponents` the `<Suspense>` is required, and without it the whole page becomes dynamic. Leave it out of pages you want fully static.

### 4. Use it in your code

```ts
import { log, recordServerError, traceUpstream } from "@/lib/web-monitor/server";

// A call to another service, shown under Requests and in the trace.
const cart = await traceUpstream("Commerce: getCart", COMMERCE_URL, async (report) => {
  const res = await fetch(COMMERCE_URL, { method: "POST", body });
  const json = await res.json();
  // Failures that don't throw, such as errors inside a 200 response:
  if (json.errors) report({ ok: false, status: res.status, reason: "graphql", message: json.errors[0]?.message });
  return json.data;
});

// Log lines, linked to the current request's trace.
log.info("Cart loaded", { items: cart.items.length });
log.warn("Price fallback used", { sku });

// Errors you catch yourself (uncaught request and render errors are reported automatically).
try {
  await sendConfirmationEmail(order);
} catch (error) {
  recordServerError(error, "/checkout", { kind: "email" });
}
```

Keep log messages short and put values in the second argument. The monitor removes emails, card numbers, tokens and URL query strings before storing anything.

### 5. Check it

Run the app, open two or three pages, then open the monitor:

- **Overview** and **Performance**: page views and vitals (switch browser tabs once; the script sends when the tab is hidden).
- **Traces**: one trace per request, with render steps and `fetch` calls.
- **Logs**: `log.info` lines and server `console.warn`/`console.error` output.
- **Issues**: throw an error in a page to see it; it links to its trace.

Nothing is sent during `next build`. Only the Node.js runtime is monitored; Edge routes and Edge middleware are not.

## Node.js (Express, Connect, `node:http`)

About 10 minutes. One file, no packages to install. Node.js 18 or later; the app must use ES modules (`import`), or Node.js 22+ to `require()` it.

### 1. Copy the files

```bash
node kit/install.mjs node ../my-api lib
```

This adds `lib/web-monitor.mjs` and `lib/web-monitor.d.mts` (types for TypeScript projects).

### 2. Environment variables

```env
WEB_MONITOR_URL=https://monitor.example.com   # empty = monitoring off
WEB_MONITOR_KEY=                              # the monitor's INGEST_KEY
WEB_MONITOR_APP_ID=my-api
WEB_MONITOR_ENV=production                    # defaults to NODE_ENV
WEB_MONITOR_RELEASE=                          # optional
WEB_MONITOR_TRACE_SAMPLE_RATE=                # optional, 0–1; default 1
WEB_MONITOR_CAPTURE_CONSOLE=                  # optional; false = don't send console.warn/error
```

Or pass the same settings to `startWebMonitor({ url, key, appId, env, release, traceSampleRate, captureConsole })`.

### 3. Express

```js
import express from "express";
import { errorHandler, log, requestHandler, startWebMonitor, traceUpstream } from "./lib/web-monitor.mjs";

startWebMonitor();

const app = express();
app.use(requestHandler()); // first, before your routes

app.get("/orders/:id", async (req, res) => {
  const order = await traceUpstream("Orders DB: find", ORDERS_URL, () => fetch(`${ORDERS_URL}/${req.params.id}`).then((r) => r.json()));
  log.info("Order viewed", { status: order.status });
  res.json(order);
});

app.use(errorHandler()); // after your routes, before your own error handler
```

Each request becomes a trace named by its route pattern (`GET /orders/:id`), so requests for different ids are grouped. Errors passed to `next(err)` (and, in Express 5, thrown from async handlers) are reported with their route and trace; unhandled rejections and uncaught exceptions are reported too.

### 4. Other servers

```js
import http from "node:http";
import { setRoute, startWebMonitor, withRequest } from "./lib/web-monitor.mjs";

startWebMonitor();
http
  .createServer((req, res) =>
    withRequest(req, res, () => {
      setRoute("/health"); // the route pattern, if your router knows it
      res.end("ok");
    }),
  )
  .listen(3000);
```

For Fastify, Koa or Hono, call `withRequest` from the framework's earliest hook so the rest of the request runs inside it, and `setRoute` once the route is known.

### 5. Link browser errors to the trace (server-rendered HTML)

Put the current trace in the page head:

```js
import { traceparent } from "./lib/web-monitor.mjs";

const tp = traceparent();
const head = tp ? `<meta name="traceparent" content="${tp}">` : "";
```

### 6. Shutting down

Items are sent every 2 seconds. If your app handles `SIGTERM` itself, call `await flush()` before it exits so the last batch is not lost.

## Source maps

Production JavaScript is minified, so a browser error's stack reads like `0ftn6xffpadye.js:1:307`. Upload the build's source maps to the monitor and the issue page shows the original file, line, function and the code around it instead (the minified stack stays one click away). Works for any site whose build writes source maps: Next.js, Vite, webpack, esbuild.

**1. On the monitor**, set `SOURCEMAP_KEY` (generate one with `openssl rand -hex 32`). Maps are stored gzipped in MongoDB by default; set `SOURCEMAP_STORAGE=s3` and `SOURCEMAP_S3_BUCKET` to keep them in S3 instead ([deploy guide](../docs/deploy.md)).

**2. Make the build write browser source maps:**

| Build tool | Setting |
| --- | --- |
| Next.js | `productionBrowserSourceMaps: true` in `next.config.ts` |
| Vite | `build: { sourcemap: "hidden" }` in `vite.config.ts` (maps without a link from the script) |
| webpack | `devtool: "hidden-source-map"` |

**3. Give every build a release**, the same value in the browser script and the upload: for example the commit hash in `WEB_MONITOR_RELEASE` (Next.js kit) or `data-release` (script tag). On Vercel, the Next.js kit and the upload script both default to the deployed commit, so there is nothing to set.

**4. Upload after the build**, in the same pipeline. The install script copied `scripts/upload-sourcemaps.mjs` into your project (or copy it with `node kit/install.mjs scripts ../my-site`):

```bash
# Next.js
next build && node scripts/upload-sourcemaps.mjs --dir .next/static --url-prefix /_next/static --delete

# Vite (assets served from the site root)
vite build && node scripts/upload-sourcemaps.mjs --dir dist --url-prefix / --delete
```

It reads `WEB_MONITOR_URL`, `WEB_MONITOR_SOURCEMAP_KEY` (the monitor's `SOURCEMAP_KEY`), the app id and the release from the environment, or from `--url`, `--key`, `--app`, `--release`. `--url-prefix` is the URL path the folder is served at; with `basePath` or `assetPrefix` include that path (`/shop/_next/static`). `--delete` removes the map files after uploading so they are not served publicly. Use `--dry-run` to see which script each map belongs to.

A failed upload only prints a warning, so a monitor outage never stops a deploy; add `--strict` to fail the build instead. A missing setting always fails it.

**Good to know**

- Maps are matched by the script's URL path, so the domain or CDN does not matter. A map from another release is used only for scripts with a content hash in their name (as Next.js and Vite produce), because then the file is identical.
- Maps of the newest 5 releases are always kept; older releases are removed after `RETENTION_DAYS`.
- Maps contain your source code. They are only shown to people who can sign in to the dashboard.
- On Vercel, a request body is limited to 4.5 MB, so one gzipped map larger than that cannot be uploaded to a monitor hosted there. Very large bundles are better split, or the monitor hosted elsewhere (Docker).
- Server stacks (Next.js server, Node.js) are not minified and are shown as they are.

## Deploy reports

`scripts/mark-deploy.mjs` (copied with every install) tells the monitor about a deploy: commit, branch, author and a link, detected on GitHub Actions, AWS Amplify, AWS CodeBuild, GitLab, Bitbucket and Vercel. Run it at the end of the deploy:

```bash
node scripts/mark-deploy.mjs
```

It reads `WEB_MONITOR_URL`, `WEB_MONITOR_KEY` (the monitor's `INGEST_KEY`), the app id, the environment and the release (default: the commit's first 12 characters, the same default as the Next.js kit and the source map upload). A failed report only warns. Setups for Amplify, GitHub Actions, EC2, Docker and others, and how releases are compared: [docs/deploys.md](../docs/deploys.md).

## What gets sent

| Item | Contents |
| --- | --- |
| Error | Name, message, stack (15 lines), route pattern, kind, trace id |
| Request span | Method and route pattern, status, duration, trace and parent ids |
| Upstream span | The name you gave, the host only (no path or query), status, duration, failure reason |
| Log line | Level, message, the attributes you passed, trace id |

Never sent: request or response bodies, headers, cookies, query strings, full URLs of upstream calls. The monitor also removes emails, card numbers and tokens from every text field on arrival.
