# @deekshithnb/web-monitor

Connects a Next.js (App Router) site to Web Monitor: page views, Web Vitals, page load time, browser errors and failed requests from the browser; server errors, request traces, logs and calls to other services from the server.

## Install

The package is published in two places, with the same name and code:

| Registry | Name | Needs |
| --- | --- | --- |
| npm | `@deekshithnb/web-monitor` | Nothing: `npx @deekshithnb/web-monitor init` |
| GitHub Packages | `@deekshithnb/web-monitor` | A `.npmrc` (below); then `npx @deekshithnb/web-monitor init` |

Use npm unless you have a reason not to. GitHub's registry asks for a token even to install: add to the site's `.npmrc` (commit this file; the token comes from the environment):

```ini
@deekshithnb:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${GITHUB_PACKAGES_TOKEN}
```

`GITHUB_PACKAGES_TOKEN` is a GitHub personal access token (classic) with the `read:packages` scope, set on your machine and in the build environment (for example as an AWS Amplify environment variable).

## Set up

In your Next.js project:

```bash
npx @deekshithnb/web-monitor init
```

It asks for the monitor URL and ingest key (or pass `--url` and `--key`), then:

| Step | Result |
| --- | --- |
| Installs this package | With your package manager (npm, pnpm, yarn or bun) |
| `instrumentation.ts` | One line: `export { register, onRequestError } from "@deekshithnb/web-monitor/instrumentation";` |
| `app/api/web-monitor/[...path]/route.ts` | One line: `export { GET, POST } from "@deekshithnb/web-monitor/route";` |
| Root layout | `<WebMonitor />` before `</body>` |
| `.env.local` | `WEB_MONITOR_URL` and `WEB_MONITOR_KEY`; git ignores the file |

It never overwrites a file. What it cannot do safely (an existing `instrumentation.ts`, a `proxy.ts` that guards `/api/*`, AWS Amplify settings) is listed at the end with the exact lines to add.

Then set the same two variables on your host for production:

```env
WEB_MONITOR_URL=https://monitor.example.com
WEB_MONITOR_KEY=<the monitor's INGEST_KEY>
```

Optional: `WEB_MONITOR_APP_ID` (default: your package.json name), `WEB_MONITOR_ENV` (default: `NODE_ENV`), `WEB_MONITOR_RELEASE` (default: the deployed commit on Vercel), `WEB_MONITOR_TRACE_SAMPLE_RATE` (0–1, for busy sites). Without `WEB_MONITOR_URL` everything is off.

**AWS Amplify** passes its variables to the build only. In `amplify.yml`, before `npm run build`:

```yaml
- echo "WEB_MONITOR_RELEASE=${AWS_COMMIT_ID:0:12}" >> .env.production
- env | grep -e ^WEB_MONITOR_ >> .env.production
```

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
