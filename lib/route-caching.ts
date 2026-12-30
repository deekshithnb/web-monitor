import type { Filters } from "./filters";
import { formatBytes, formatMs, formatPercent } from "./format";
import { emptyHistogram, featureOff, mergeHistograms, quantile, readRollups, DURATION_BOUNDS, SIZE_BOUNDS, type Granularity, type Histogram } from "./rollups";
import type { RollupDoc } from "./types";

// Caching headers, size and timing per route (package 2.0+, responses.ts):
// how each route's pages are sent, whether the CDN may keep them, how big
// they are, and plain-English insights on what to change. Read from hourly
// or daily rollups, never from raw requests.

const counts = (v: unknown) => (v && typeof v === "object" ? (v as Record<string, number>) : {});
const sum = (o: Record<string, number>) => Object.values(o).reduce((a, n) => a + n, 0);

export type RouteCachingRow = {
  route: string;
  variant: string;
  /** Next.js gave no route pattern: `route` is the path with ids grouped. */
  unnamed: boolean;
  requests: number;
  /** Share of responses a shared cache (the CDN) was allowed to keep. */
  cdnShare: number;
  /** The Cache-Control policy most responses had: no-store, private, no-cache, public or none. */
  policy: string;
  policyShare: number;
  sMaxAgeShare: number;
  swrShare: number;
  /** Next.js ISR answers (x-nextjs-cache), when the route uses ISR. */
  isr: { hit: number; miss: number; stale: number };
  compressedShare: number;
  errorShare: number;
  coldStarts: number;
  bytesP50: number | null;
  bytesP95: number | null;
  ttfbP75: number | null;
  durationP75: number | null;
  /** Median size in the previous period of the same length, for size jumps. */
  previousBytesP50: number | null;
};

type Acc = {
  unnamed: boolean;
  n: number;
  status: Record<string, number>;
  policy: Record<string, number>;
  isr: Record<string, number>;
  cdn: number;
  smax: number;
  swr: number;
  comp: number;
  cold: number;
  bytes: Histogram;
  ttfb: Histogram;
  dur: Histogram;
};

function accumulate(docs: RollupDoc[]) {
  const out = new Map<string, Acc>();
  const add = (a: Record<string, number>, b: Record<string, number>) => {
    for (const [k, n] of Object.entries(b)) a[k] = (a[k] ?? 0) + n;
  };
  for (const d of docs) {
    const k = `${d.variant ?? "document"}|${d.unnamed ? "u" : ""}|${d.name}`;
    let acc = out.get(k);
    if (!acc) {
      acc = { unnamed: d.unnamed === true, n: 0, status: {}, policy: {}, isr: {}, cdn: 0, smax: 0, swr: 0, comp: 0, cold: 0, bytes: emptyHistogram(), ttfb: emptyHistogram(), dur: emptyHistogram() };
      out.set(k, acc);
    }
    acc.n += d.n;
    add(acc.status, counts(d.status));
    add(acc.policy, counts(d.policy));
    add(acc.isr, counts(d.isr));
    for (const f of ["cdn", "smax", "swr", "comp", "cold"] as const) acc[f] += Number(d[f] ?? 0);
    mergeHistograms(acc.bytes, d.bytes as Histogram | undefined);
    mergeHistograms(acc.ttfb, d.ttfb as Histogram | undefined);
    mergeHistograms(acc.dur, d.dur as Histogram | undefined);
  }
  return out;
}

const MAX_ROWS = 100;

/**
 * Whether a real path ("/products/elf-bar") belongs to a Next.js route
 * pattern ("/products/[slug]", "/docs/[...parts]", "/shop/[[...filters]]").
 */
export function matchesRoute(pattern: string, path: string) {
  if (pattern === path) return true;
  const escaped = pattern
    .split("/")
    .map((seg) =>
      /^\[\[\.\.\..+\]\]$/.test(seg) ? "(?:/.*)?" : /^\[\.\.\..+\]$/.test(seg) ? "/.+" : /^\[.+\]$/.test(seg) ? "/[^/]+" : seg ? `/${seg.replace(/[.*+?^${}()|\\]/g, "\\$&")}` : "",
    )
    .join("");
  return new RegExp(`^${escaped || "/"}/?$`).test(path);
}

/**
 * The table needs totals, not a time series: over 2 days it reads daily
 * buckets (one document per route and day) instead of hourly ones. Daily
 * buckets are whole UTC days, so the edges of the range round out to them.
 */
export const cachingGranularity = (rangeMs: number): Granularity => (rangeMs > 2 * 86400_000 ? "1d" : "1h");

/** Every route, or with `path` only the routes that path belongs to (the route detail page). */
export async function getRouteCaching(filters: Filters, path?: string) {
  if (featureOff("route")) return { off: true as const, rows: [], insights: [] };
  const length = filters.to.getTime() - filters.from.getTime();
  const previousRange = { ...filters, from: new Date(filters.from.getTime() - length), to: filters.from };
  const gran = cachingGranularity(length);
  const [current, previous] = await Promise.all([readRollups("route", filters, {}, gran), readRollups("route", previousRange, {}, gran)]);
  const keep = (d: RollupDoc) => !path || matchesRoute(d.name, path);
  const now = accumulate(current.docs.filter(keep));
  const before = accumulate(previous.docs.filter(keep));

  const rows: RouteCachingRow[] = [...now.entries()].map(([k, a]) => {
    const [variant, , ...rest] = k.split("|");
    const policies = Object.entries(a.policy).sort((x, y) => y[1] - x[1]);
    const prev = before.get(k);
    return {
      route: rest.join("|"),
      variant,
      unnamed: a.unnamed,
      requests: a.n,
      cdnShare: a.n ? a.cdn / a.n : 0,
      policy: policies[0]?.[0] ?? "none",
      policyShare: a.n && policies[0] ? policies[0][1] / a.n : 0,
      sMaxAgeShare: a.n ? a.smax / a.n : 0,
      swrShare: a.n ? a.swr / a.n : 0,
      isr: { hit: a.isr.HIT ?? 0, miss: a.isr.MISS ?? 0, stale: a.isr.STALE ?? 0 },
      compressedShare: a.n ? a.comp / a.n : 0,
      errorShare: a.n ? (a.status["5xx"] ?? 0) / a.n : 0,
      coldStarts: a.cold,
      bytesP50: quantile(a.bytes, 0.5, SIZE_BOUNDS),
      bytesP95: quantile(a.bytes, 0.95, SIZE_BOUNDS),
      ttfbP75: quantile(a.ttfb, 0.75, DURATION_BOUNDS),
      durationP75: quantile(a.dur, 0.75, DURATION_BOUNDS),
      previousBytesP50: prev ? quantile(prev.bytes, 0.5, SIZE_BOUNDS) : null,
    };
  });
  rows.sort((a, b) => (a.variant === "document" ? 0 : 1) - (b.variant === "document" ? 0 : 1) || b.requests - a.requests);
  return { off: false as const, rows: rows.slice(0, MAX_ROWS), insights: routeInsights(rows), totalRoutes: rows.length };
}

export type RouteCaching = Awaited<ReturnType<typeof getRouteCaching>>;

// --- Insights -----------------------------------------------------------------

export type Insight = {
  severity: "poor" | "warn" | "info";
  route: string;
  /** "/products/[slug] is never cached at the CDN · 412 KB HTML" */
  title: string;
  what: string;
  why: string;
  cause: string;
  fix: string;
};

// Pages usually the same for every visitor (storefront and content pages), where caching at the CDN is safe.
const PUBLIC_ROUTE = /^\/$|^\/(?:\[locale\]\/|\[lang\]\/)?(?:products?|p|collections?|categor(?:y|ies)|c|catalog|shop|brands?|blog|news|pages?|content|cms|landing|deals|sale|new|search|[^/]*\[[^\]]+\][^/]*)(?:\/|$)/i;
const PRIVATE_ROUTE = /(account|cart|checkout|login|logout|register|wishlist|order|profile|admin|api)(\/|$)/i;
const MIN_REQUESTS = 20;
const LARGE_HTML = 200 * 1024;
const HUGE_HTML = 500 * 1024;

export function isPublicRoute(route: string) {
  return PUBLIC_ROUTE.test(route) && !PRIVATE_ROUTE.test(route);
}

const POLICY_TEXT: Record<string, string> = {
  "no-store": "`no-store`",
  private: "`private`",
  "no-cache": "`no-cache`",
  none: "no Cache-Control header",
  public: "a public Cache-Control header",
};

/** Plain-English findings for the routes, worst first: each says what happened, why it matters, the likely cause and a fix. */
export function routeInsights(rows: RouteCachingRow[]): Insight[] {
  const out: Insight[] = [];
  for (const r of rows) {
    if (r.requests < MIN_REQUESTS) continue;
    const size = r.bytesP50 !== null ? `${formatBytes(Math.round(r.bytesP50))} HTML` : "";
    const ttfb = r.ttfbP75 !== null ? formatMs(Math.round(r.ttfbP75)) : null;

    if (r.variant === "document" && isPublicRoute(r.route) && r.cdnShare < 0.05 && ["no-store", "private", "no-cache", "none"].includes(r.policy)) {
      out.push({
        severity: "poor",
        route: r.route,
        title: `${r.route} is never cached at the CDN${size ? ` · ${size}` : ""}`,
        what: `${formatPercent(r.policyShare)} of ${r.requests} page responses were sent with ${POLICY_TEXT[r.policy] ?? r.policy}, so the CDN has to ask the server for every visit.`,
        why: `Every visitor waits for the server to build the page${ttfb ? ` (${ttfb} to the first byte for most visits)` : ""}, and every visit costs server time and backend calls.`,
        cause: "Next.js sends `private, no-cache, no-store` when a page reads `cookies()`, `headers()` or `searchParams`, makes `cache: 'no-store'` fetches, calls `connection()`, or sets `dynamic = 'force-dynamic'`.",
        fix: "If the page is the same for every visitor, make it static or ISR: add `export const revalidate = 300` and move per-visitor parts (cart count, account menu) into client components. Or send `Cache-Control: public, s-maxage=300, stale-while-revalidate=86400` from `next.config` headers.",
      });
    } else if (r.variant === "document" && isPublicRoute(r.route) && r.policy === "public" && r.sMaxAgeShare < 0.5 && r.cdnShare >= 0.05) {
      out.push({
        severity: "warn",
        route: r.route,
        title: `${r.route} is cached by browsers but has no CDN lifetime`,
        what: `Most responses have \`max-age\` but no \`s-maxage\` (${formatPercent(r.sMaxAgeShare)} have one).`,
        why: "Each browser keeps its own copy, but the CDN cannot rely on a shared lifetime, so first visits still reach the server.",
        cause: "The Cache-Control header sets a browser lifetime only.",
        fix: "Add `s-maxage=300` (or `export const revalidate = 300`, which Next.js turns into `s-maxage`) so the CDN serves one copy to everyone.",
      });
    }
    if (r.variant === "document" && r.sMaxAgeShare >= 0.5 && r.swrShare < 0.5) {
      out.push({
        severity: "info",
        route: r.route,
        title: `${r.route} makes visitors wait when the CDN copy expires`,
        what: `${formatPercent(r.sMaxAgeShare)} of responses can be cached at the CDN, but only ${formatPercent(r.swrShare)} allow \`stale-while-revalidate\`.`,
        why: "When the cached copy expires, the next visitor waits for a fresh build instead of getting the old copy while the CDN refreshes it.",
        cause: "The Cache-Control header has `s-maxage` without `stale-while-revalidate`.",
        fix: "Add `stale-while-revalidate=86400` to the header (Next.js ISR pages send it by default).",
      });
    }
    if (r.variant === "document" && r.bytesP50 !== null && r.bytesP50 > LARGE_HTML) {
      out.push({
        severity: r.bytesP50 > HUGE_HTML ? "poor" : "warn",
        route: r.route,
        title: `${r.route} sends ${formatBytes(Math.round(r.bytesP50))} of HTML`,
        what: `The median page is ${formatBytes(Math.round(r.bytesP50))}${r.bytesP95 !== null && r.bytesP95 > r.bytesP50 * 1.1 ? ` (the largest 5% over ${formatBytes(Math.round(r.bytesP95))})` : ""}${r.compressedShare < 0.5 ? ", sent uncompressed by the server" : ""}.`,
        why: "Large HTML takes longer to download and parse, especially on phones, and delays the first paint.",
        cause: "Usually data passed to client components (whole product or category objects end up in the page's embedded payload), long lists rendered at once, or inline SVG and CSS.",
        fix: "Pass client components only the fields they show, paginate or lazy-load long lists, and move large inline SVG to files.",
      });
    }
    if (r.variant === "document" && r.bytesP50 !== null && r.previousBytesP50 && r.bytesP50 >= r.previousBytesP50 * 1.3 && r.bytesP50 - r.previousBytesP50 >= 50 * 1024) {
      out.push({
        severity: "warn",
        route: r.route,
        title: `${r.route} grew ${formatPercent(r.bytesP50 / r.previousBytesP50 - 1)} in size`,
        what: `The median page went from ${formatBytes(Math.round(r.previousBytesP50))} to ${formatBytes(Math.round(r.bytesP50))} compared with the previous period.`,
        why: "A sudden jump usually means a change shipped more data or markup to every visitor, which slows every page view.",
        cause: "A recent deploy that passes more data to client components, renders more items, or inlines more content.",
        fix: "Compare the latest releases on the Releases page, and check what the changed components pass to client components.",
      });
    }
    const isrTotal = r.isr.hit + r.isr.miss + r.isr.stale;
    if (isrTotal >= MIN_REQUESTS && (r.isr.miss + r.isr.stale) / isrTotal >= 0.5) {
      out.push({
        severity: "warn",
        route: r.route,
        title: `${r.route} is rebuilt more often than it is served from the ISR cache`,
        what: `${formatPercent((r.isr.miss + r.isr.stale) / isrTotal)} of ISR answers were MISS or STALE.`,
        why: "Each rebuild runs the page's backend calls again, so visitors see the slower server time more often.",
        cause: "A short `revalidate`, frequent on-demand revalidation (`revalidateTag`/`revalidatePath`), or many rarely visited pages.",
        fix: "Use a longer `revalidate` for data that changes rarely, revalidate by tag only when the data changes, and pre-render popular pages.",
      });
    }
  }
  const order = { poor: 0, warn: 1, info: 2 };
  return out.sort((a, b) => order[a.severity] - order[b.severity]);
}
