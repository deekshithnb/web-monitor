# @deekshithnb/web-monitor

Connects a Next.js (App Router) site to Web Monitor: page views, Web Vitals, page load time, browser errors and failed requests from the browser; server errors, request traces, logs and calls to other services from the server.

## Installation

### Before you start

- A Next.js **App Router** site, Next.js 15.3 or later, Node.js 20.9 or later.
- A running Web Monitor, and two values from it:
  - **Monitor URL**, for example `https://web-monitor-shop.vercel.app` (no `/` at the end). `https://<monitor URL>/healthz` should answer `ok`.
  - **Ingest key**: the monitor's `INGEST_KEY` environment variable.
- One monitor per production site: the dashboard does not filter by app yet, so two sites on one monitor mix their numbers.

### 1. Run the setup command

In the site's folder:

```bash
npx @deekshithnb/web-monitor init
```

Enter the monitor URL and ingest key when asked, or pass them: `--url https://<monitor URL> --key <ingest key>`. Other options: `--app <id>` and `--env staging`, and `--no-install`, `--no-env`, `--no-layout` to skip a step.

It makes these changes, never overwriting a file:

| File | Change |
| --- | --- |
| `package.json` | Adds `@deekshithnb/web-monitor` (npm, pnpm, yarn or bun, whichever the project uses) |
| `instrumentation.ts` | New, one line: `export { register, onRequestError } from "@deekshithnb/web-monitor/instrumentation";` |
| `app/api/web-monitor/[...path]/route.ts` | New, one line: `export { GET, POST } from "@deekshithnb/web-monitor/route";` |
| `app/layout.tsx` | Adds `<WebMonitor />` just before `</body>`, with its import |
| `.env.production` | Adds `WEB_MONITOR_URL` and `WEB_MONITOR_KEY` |
| `.gitignore` | Adds `!.env.production`, only if it ignores `.env*` (so the file can be committed) |

Projects with a `src/` folder get the files in `src/`. Running the command again is safe.

### 2. Finish what it lists under "Still to do"

Most projects have nothing here. It lists:

- **An existing `instrumentation.ts`**: it is left unchanged. Add Web Monitor to it:

  ```ts
  import { register as registerWebMonitor, onRequestError } from "@deekshithnb/web-monitor/instrumentation";

  export { onRequestError }; // or call it from your own onRequestError

  export async function register() {
    await registerWebMonitor();
    // …your existing code
  }
  ```

- **A `proxy.ts` or `middleware.ts`** that requires sign-in or rewrites `/api/*`: let `/api/web-monitor/*` through, for example `matcher: ["/((?!api/web-monitor|_next/static|_next/image|favicon.ico).*)"]`.
- **A layout it could not edit**: add the script yourself, inside `<body>` of the root layout:

  ```tsx
  import { WebMonitor } from "@deekshithnb/web-monitor";
  // …
  <body>
    {children}
    <WebMonitor />
  </body>
  ```

- **Empty settings** (no URL or key entered): fill them in `.env.production`.

### 3. Cookie consent (only if the site has a consent banner)

```tsx
<WebMonitor consent="required" />
```

Then call `window.WebMonitor?.setConsent(true)` when the visitor accepts analytics, and `setConsent(false)` when they decline. Nothing is sent before that.

### 4. Try it locally

`next dev` does not read `.env.production` (so development traffic never reaches the monitor); use a production build:

```bash
npm run build && npm start
```

Open a few pages, then switch to another tab (this sends the batch). Check:

- DevTools → Network: `/api/web-monitor/monitor.js` answers `200` and `/api/web-monitor/ingest` answers `204`.
- The monitor, **Last hour**: page views on **Overview**, your routes on **Performance**, requests on **Traces**.

### 5. Commit and deploy

Commit everything the command changed, **`.env.production` included**:

```bash
git add package.json package-lock.json instrumentation.ts app/api/web-monitor app/layout.tsx .env.production .gitignore
```

(Use the files your project actually has: `src/…` paths, `pnpm-lock.yaml`, and so on.) Then deploy as usual.

**Nothing to set on the host.** Next.js reads `.env.production` during the build and when the server runs, so this works the same on Vercel, AWS Amplify, EC2 and Docker:

- **AWS Amplify:** no `amplify.yml` changes and no console variables. If you added `WEB_MONITOR_*` lines to `amplify.yml` or variables to the console before, remove them; console variables would take precedence over the file.
- A variable set on the host always takes precedence over the file, for example `WEB_MONITOR_ENV=staging` on a staging branch.

The ingest key is in git this way. It only lets someone send data to the monitor, never read it. Keep the repository private, and if the key leaks, change `INGEST_KEY` on the monitor and in `.env.production`.

### 6. Check production

After the deploy, browse the live site for a minute, then open the monitor:

- **Overview**: page views and the **Live now** count.
- **Performance**: your routes with load times and Web Vitals.
- **Traces** and **Logs**: server requests.
- **Releases**: the new deploy. Each deploy is its own release: the commit on Vercel, the Next.js build ID elsewhere.

Then add alert rules (email, Slack or webhook) under **Alerts** on the monitor.

### Settings

All optional except the first two; put them in `.env.production` (or on the host):

| Variable | Default | Purpose |
| --- | --- | --- |
| `WEB_MONITOR_URL` | none: monitoring off | The monitor's URL |
| `WEB_MONITOR_KEY` | none | The monitor's `INGEST_KEY`. Never prefix it with `NEXT_PUBLIC_` |
| `WEB_MONITOR_APP_ID` | the package.json name | App ID shown on the dashboard |
| `WEB_MONITOR_ENV` | `NODE_ENV` | Environment filter, e.g. `staging` |
| `WEB_MONITOR_RELEASE` | commit on Vercel, build ID elsewhere | Release name on the Releases page |
| `WEB_MONITOR_TRACE_SAMPLE_RATE` | `1` | Share of server requests traced (0–1), for busy sites |
| `WEB_MONITOR_CAPTURE_CONSOLE` | `true` | `false`: don't send server `console.warn` / `console.error` |
| `WEB_MONITOR_FLUSH` | detected | `request`: send each request's data as it ends (needed on serverless hosts such as Amplify, Vercel and Netlify, which are detected automatically); `interval`: every 2 seconds |

**Checking a deployment:** open `https://your-site/api/web-monitor/status`. It shows whether monitoring and tracing run on the server and the monitor's answer to the last send (`202` is good; `401` means `WEB_MONITOR_KEY` doesn't match the monitor's `INGEST_KEY`; `503` means the monitor has no `INGEST_KEY`), without showing any URL or key.

### Updating

```bash
npm update @deekshithnb/web-monitor
```

The files `init` added never change between versions. Sites set up with 1.0.1 or 1.0.2 (settings in `.env.local` and on the host): run `npx web-monitor init` once more to create `.env.production`, commit it, and remove the host variables.

### Installing from GitHub Packages instead of npm

The same package is also on GitHub Packages, which asks for a token even to install. Add to the site's `.npmrc` (commit this file; the token comes from the environment), then follow the steps above:

```ini
@deekshithnb:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${GITHUB_PACKAGES_TOKEN}
```

`GITHUB_PACKAGES_TOKEN` is a GitHub personal access token (classic) with the `read:packages` scope, set on your machine and in the build environment. Use npm unless you have a reason not to.

## Use in your code

```ts
import { log, traceUpstream, recordServerError } from "@deekshithnb/web-monitor/server";

log.warn("Cart total mismatch", { cartId });

const cart = await traceUpstream("Magento: get cart", url, async (report) => {
  const res = await fetch(url);
  report({ ok: res.ok, status: res.status });
  return res.json();
});
```

`<WebMonitor />` takes `consent="required"` for sites with a cookie banner (call `window.WebMonitor.setConsent(true)` when the visitor accepts), plus `sampleRate`, `ignoreErrors`, `ignoreUrls`, `traceOrigins` and `nonce`. `<TraceMeta />` in a per-request page links that page's browser errors to the server request that rendered it.

### Server actions and business events (2.0)

```ts
"use server";
import { monitorAction, track } from "@deekshithnb/web-monitor/server";

export const addToCart = monitorAction("addToCart", async (sku: string, qty: number) => {
  // … unchanged; return { error: "Out of stock" } for a handled failure …
});

track("order_placed", { total: 64.99, items: 3, payment: "card" });
```

`monitorAction` records each call's duration and outcome and never reads arguments or results beyond that; `track` counts server-side events with safe properties only. Caching headers, response size per route and server health need no code at all. Details, privacy rules, switches and storage: [docs/server-metrics.md](../../docs/server-metrics.md).

**Upgrading from 1.x:** no code change; `instrumentation.ts` and the route stay the same. Deploy the monitor before the 2.0 package so it understands the new items (older monitors ignore them safely).

## Deploys and source maps

```bash
npx web-monitor mark-deploy           # after a deploy: marks it on the charts and starts the release comparison
npx web-monitor upload-sourcemaps --dir .next/static --url-prefix /_next/static --delete
```

## How it works

The browser loads the script from `/api/web-monitor/monitor.js` and sends to `/api/web-monitor/ingest`, both on your own domain. The route adds the ingest key on the server, so the key never reaches the browser and your Content-Security-Policy needs only `'self'`. On the server, `register()` starts a background sender and an OpenTelemetry tracer, so Next.js records a span for every request, render and `fetch`; errors are reported through `onRequestError` with their route.

The package is built from the monitor's Next.js kit (`kit/nextjs`): `npm run build` in `packages/next`.

## Publishing a new version

Releases are published by `.github/workflows/publish-package.yml`, to both registries:

1. Raise `version` in `packages/next/package.json` (for example `1.0.1`; `npm version patch` in `packages/next`).
2. Commit, then push a tag with that version: `git tag web-monitor-v1.0.1 && git push origin web-monitor-v1.0.1`.
3. The workflow runs the package and kit tests, then publishes to npm (with provenance) and to GitHub Packages.

It can also be started from the Actions tab (**Publish package → Run workflow**), choosing either registry.

**Once, before the first release:**

- **npm:** the `@deekshithnb` scope is the npm account `deekshithnb`. Create an access token on npmjs.com (**Access Tokens → Generate New Token → Granular Access Token**, read and write for packages, with "bypass two-factor authentication" allowed so the workflow can publish) and save it as the repository secret `NPM_TOKEN` (GitHub → Settings → Secrets and variables → Actions).
- **GitHub Packages:** nothing; the workflow uses its own token. After the first release, the package appears under the repository's **Packages**; its visibility follows the repository (public).

A version can be published only once per registry: to fix a release, publish the next version.
