# Server metrics (package 2.0)

Four server-side features, added in `@deekshithnb/web-monitor` 2.0.0 and the matching monitor release:

| Feature | Storefront change | Where it shows |
| --- | --- | --- |
| **Caching headers and response size per route** | None | Performance → *Caching and page size* (and on each route's page) |
| **Server health** | None | **Server** |
| **Server actions by name** | One `monitorAction()` line per action | **Actions** |
| **Business events** | A few `track()` calls | **Events** |

The existing data-cache view on the Requests page (*Served from cache*) is unchanged and complements the caching view: it explains backend calls, while *Caching and page size* explains whole pages.

## Using it

### Caching headers, size and server health: nothing to add

With package 2.0, `instrumentation.ts` (which already re-exports `register`) starts both. To check a deployed site, open `/api/web-monitor/status` on it: `features.routes` and `features.health` should be `true`.

### Server actions: one line each

```ts
"use server";
import { monitorAction } from "@deekshithnb/web-monitor/server";

export const addToCart = monitorAction("addToCart", async (sku: string, qty: number) => {
  // … unchanged …
  if (!inStock) return { error: "Out of stock" }; // a handled failure
  return { ok: true };
});
```

- **Counted as a handled failure:** a result with an `error` field, `ok: false` or `success: false`. Anything thrown counts as an error, and the wrapper rethrows exactly what was thrown.
- **The wrapper never changes the action:** it returns exactly what the action returns, keeps its signature, and never reads arguments or results beyond that check.
- **Next.js signals are not errors:** `redirect()` counts as a success (an order that redirects to the thank-you page worked); `notFound()`, `forbidden()` and `unauthorized()` count as handled failures ("Not found", "Forbidden", "Unauthorized"). All of them are rethrown unchanged, so Next.js handles them as before.
- **Options:**
  - `isFailure(result)` decides what counts as a failure;
  - `reason({ result, error })` gives a short reason, for example an error code.

  Reasons are always cleaned (see [Privacy](#privacy-and-redaction)).

```ts
export const pay = monitorAction("pay", payImpl, {
  isFailure: (r) => r.status === "declined",
  reason: ({ result, error }) => (error ? "exception" : result?.declineCode),
});
```

### Business events: a few calls

```ts
import { track } from "@deekshithnb/web-monitor/server";

track("checkout_started", { items: 3 });
track("order_placed", { total: 64.99, items: 3, payment: "card" });
track("payment_failed", { reason: "declined" });
```

- **Server only:** consent banners and ad blockers don't affect it.
- **Safe to call anywhere:** it only updates a counter in memory, so it never throws or blocks.
- **Optional:** restrict events to a schema once at startup. Unknown events, properties and values are then dropped.

```ts
import { defineEvents } from "@deekshithnb/web-monitor/server";
defineEvents({
  checkout_started: { items: "number" },
  order_placed: { total: "number", items: "number", payment: ["card", "paypal", "apple_pay"] },
  payment_failed: { reason: ["declined", "fraud", "timeout", "other"] },
});
```

## Feature switches

| Where | Variable | Effect |
| --- | --- | --- |
| Site (package) | `WEB_MONITOR_ROUTE_METRICS=false` | No response wrapping and no route figures |
| Site | `WEB_MONITOR_SERVER_HEALTH=false` | No health sampler |
| Site | `WEB_MONITOR_ACTIONS=false` | `monitorAction` still runs the action, records nothing |
| Site | `WEB_MONITOR_EVENTS=false` | `track` does nothing |
| Monitor | `MONITOR_FEATURES_OFF=routes,health,actions,events` | Intake for those kinds is skipped (counted as *switched off*); their pages say so |
| Monitor | `ROLLUP_DAYS_5M`, `ROLLUP_DAYS_1H`, `ROLLUP_DAYS_1D` | Retention of each bucket size (defaults 2, 35, 400 days) |

## How it works

```
site's server (package 2.0)                          monitor
───────────────────────────                          ───────
responses.ts  ─┐ per-minute aggregates               /ingest
actions.ts    ─┤ (counts, histograms,   ──batch──▶   read + check items
events.ts     ─┘  capped maps)          schema 2      per-project limits (catalog)
health.ts      ── one sample / 30–60 s  batchId       $inc into rollups (5m · 1h · 1d)
server.ts sender: retries, gzip, caps   gzip          health_samples (raw, 7 days)
```

- **Pre-aggregation in the package.** Route responses, actions and events are counted per name and per minute in memory: counts, fixed-bucket histograms (21 duration buckets from 10 ms to 30 s, 14 size buckets from 4 KB to 4 MB), and maps capped at 10 reasons or 20 values. Each name sends one small item per batch; nothing per request is kept. The limits per minute and instance are 200 routes, 100 actions and 50 events. Routes and actions over the limit fold into `(other)`; events over it are dropped and counted.
- **Route patterns, not URLs.** Next.js names the route on the request span (`next.route`, for example `/products/[slug]`) when the span ends, just after the response finishes. A finished response waits up to 5 seconds for that, then falls back to its path with ID segments grouped. Query strings are never read.
  - The tracer *records* every request span (only the request span, not its children) but *exports* only sampled traces, so route figures count every request at the cost of one span object per request.
  - Static files, `/_next/*`, the monitor's own routes and server-action posts are skipped.
- **Sender.**
  - **Batch format:** versioned (`schema: 2`), with a random `batchId` so the monitor applies a retried batch once.
  - **Retries:** network errors, timeouts, 408, 429 and 5xx are retried twice with exponential backoff and jitter (about 300 ms, then 900 ms, ±50%). Other 4xx answers drop the batch at once, because it's a "poison" batch the monitor will never accept.
  - **Limits:** at most 3 sends are in flight; a 1,000-item queue drops the oldest when full. Each attempt times out after 8 s, long enough for a monitor that is just starting, so a retry rarely races the first copy.
  - **Gzip:** bodies over 4 KB are gzipped once the monitor has answered with `X-Web-Monitor-Accept: gzip`, so a new package never sends gzip to an old monitor.
  - **Failing open:** every drop is counted and reported with the next health sample. Nothing throws into the site.
- **Serverless hosts (Amplify/Lambda, Vercel, Netlify).** Data is sent when each request ends, kept alive with the host's `waitUntil` where Next.js offers one. Health samples are also taken on those sends (at most every 30 s), because a frozen function's timers don't fire.
- **Monitor intake.**
  - Items are checked field by field: unknown fields dropped, map keys made safe as MongoDB field names, strings scrubbed.
  - Names go through per-project limits: 300 routes, 30 routes Next.js did not name, 100 actions, 50 events, 50 reasons per action, 10 properties per event, 50 values per property. Names over a limit become `(other)`. Each instance loads a project's whole `catalog` in one query and caches it for 5 minutes.
  - **Routes without a pattern have their own budget.** If Next.js gives no route pattern (for example tracing didn't start), the path is used with ID segments grouped, marked as a path, and limited separately: 20 per minute in the package and 30 per project in the monitor. Real route patterns can never be pushed into `(other)` by them, and unused names leave the catalog after 14 days.
  - **Batches are claimed before writing.** A batch ID is claimed first and marked done after its writes. A repeat of a finished batch is skipped. A repeat that arrives while the first copy is still being written gets `503`, so the sender retries a moment later. A claim left by a crashed attempt is taken over after a minute. A failed write releases its claim, so the retry applies the batch.
  - Each item becomes one unordered bulk upsert per bucket size (`$inc`, `$max`, `$min`).
  - A gzip body is unpacked with the same 1 MB limit, so a small zip bomb can't expand.

## Data model and retention

| Collection | Holds | Kept | Indexes |
| --- | --- | --- | --- |
| `rollups` | One document per kind, bucket size, bucket, app, environment, type and name: counts, sums and histograms. `_id` is that key, so writes are idempotent upserts | 5-minute buckets **2 days** (actions and events only, for alerts and the last hour); hourly **35 days**; daily **400 days**, via TTL on `expireAt` | `{kind, gran, t, env}`, TTL `{expireAt}` |
| `health_samples` | Raw health samples, per instance | **7 days** (TTL on `ts`) | TTL `{ts}` (also serves time ranges) |
| `catalog` | Names seen per limit scope, with an `app|env` prefix | **14 days** after last seen | `{prefix}`, TTL `{lastSeen}` |
| `ingest_batches` | Batch IDs claimed (`pending`) or applied (`done`) | **1 day** | TTL `{at}` |

- **How dashboards read.** Charts read hourly buckets for ranges up to 35 days and daily beyond; actions and events also have 5-minute buckets for the last hour. The caching table needs totals only, so it reads daily buckets for ranges over 2 days (one document per route and day); those are whole UTC days, so the range's edges round out to them.
- **Percentiles** (p50, p75, p95) come from the histograms, interpolated inside the bucket and never above the recorded maximum. They're accurate to the bucket width: about ±12% for durations under 1 s, and about ±25% between buckets above that.
- **Cleanup** is done by MongoDB's TTL monitor (every 60 s), so there's no job to run or maintain.

### Storage estimate

| Kind | Assumption | Documents | Size |
| --- | --- | --- | --- |
| Routes | 50 active routes × (840 hourly + 400 daily) | 62,000 | ≈ 30 MB |
| Actions | 20 actions × (576 five-minute + 840 + 400) | 36,000 | ≈ 12 MB |
| Events | 10 events × (576 + 840 + 400) | 18,000 | ≈ 7 MB |
| Health | 3 instances × 1 sample/45 s × 7 days, plus rollups | 41,000 | ≈ 12 MB |
| **Total** | | | **≈ 60 MB, flat** |

Growth depends on the number of names and buckets, not on traffic: a busy month and a quiet month cost the same. The worst case is bounded by the limits: 300 routes × 1,240 buckets ≈ 180 MB.

## Privacy and redaction

- **Never collected:** request or response bodies, header values other than reductions of `Cache-Control`, `x-nextjs-cache`, `Content-Type` and `Content-Encoding` into counts, cookies, auth headers, query strings, full URLs, GraphQL variables, action arguments or results, and IP addresses.
- **Action failure reasons:**
  - emails become `[email]`;
  - bearer and basic tokens, and runs of 24+ letters and digits that contain a digit (session IDs, API keys), become `[token]`; long error codes without digits, such as `PAYMENT_PROVIDER_UNAVAILABLE`, are kept;
  - phone and card-like numbers become `[number]`;
  - other numbers become `#`;
  - at most 80 characters.

  The monitor scrubs again on arrival.
- **Event properties:**
  - names must look like `order_total`;
  - names for personal or payment data are dropped, checked word by word (split on `_`), so `shipping` or `product_name` are kept: email, phone, address, street, zip or postcode, card, cvv, iban, account, token, secret, password, auth, session, cookie, IP, SSN, birth date; `name` on its own or with first, last, full, user, customer, billing or shipping; and user, customer or member IDs;
  - only finite numbers, booleans and strings up to 40 characters are kept, and strings with `@`, 5 or more digits in a row, long hex IDs, URLs or runs of spaces are dropped;
  - at most 10 properties per event.

  Use `defineEvents()` to allow only what you list.
- **Isolation and access:** every rollup, sample and catalog entry is keyed by app and environment, and every page and API is behind the dashboard sign-in, as before.

## Overhead

- **Per request** (route figures): a few counter updates and one header read when the response finishes. No I/O, no synchronous network calls, and nothing added to the response.
- **Per action call:** two `performance.now()` calls and a counter update. **Per `track()`:** a few checks and a counter update.
- **Health:** one sample every 30–60 s (`process.memoryUsage`, `process.cpuUsage`). The event-loop delay histogram samples at 20 ms resolution inside libuv.
- **Network:** one batch per flush (every 2 s on long-running servers, once per request on serverless hosts), typically 1–5 KB, gzipped above 4 KB.
- **Package size:** no new dependencies. The new kit files add about 14 KB of unminified source and are loaded from `instrumentation.ts` only in the Node.js runtime. `monitorAction` and `track` don't pull in the sampler or the response wrapper.

## Rollout and rollback

1. **Deploy the monitor first.** It accepts batches from older and newer packages: older packages don't send `metric.*` items, and older monitors ignore them.
2. **Publish package 2.0.0** (tag `web-monitor-v2.0.0`).
3. **Update the storefront** (`npm install @deekshithnb/web-monitor@2.0.0`) and deploy.
4. **Check `/api/web-monitor/status` on the site**, then the Server page, Performance → *Caching and page size*, and the "Monitoring itself" panel on Server for drops.
5. **Add `monitorAction` and `track` calls** where useful, then add *Server action failing* and *Event missing* alerts.

**Rollback:**
- **Per feature:** switch it off with the site's `WEB_MONITOR_*=false` variables (no redeploy of the monitor) or the monitor's `MONITOR_FEATURES_OFF`.
- **Whole release:** downgrade the storefront to 1.0.x, which keeps working with the new monitor.
- **Monitor rollback:** safe. The new collections are simply not read, and they expire on their own.
- **Migration and backfill:** none needed. There's no historical source for these figures, so pages fill up from the first deploy.

## Known limitations

- **Release filter:** not applied to these views. Rollups leave out the release, to keep storage flat.
- **Route figures** need the host to serve through Node's `http.ServerResponse`, which covers `next start`, standalone output, Amplify, Vercel and Node adapters. The Edge runtime isn't covered.
- **Size:** what the server sends. Behind a CDN that compresses, visitors download less.
- **CPU share** is of the whole machine as Node sees it. In containers with a CPU limit it can read low.
- **Limits across instances:** per-project limits can be exceeded by a few names when several monitor instances accept a new name at the same moment.
- **Retries and errors:** if the monitor fails part way through a batch, the retry applies the whole batch again. Rollups are protected by the batch claim being released and re-taken, but that batch's errors and logs (plain inserts) can be stored twice.
- **Server page range:** its charts read the raw samples, kept 7 days, so a 14-day range shows the last 7.
- **The "Event missing" alert** runs whenever alerts are checked, every 5 s when data arrives or on the scheduler. It has no notion of business hours.
