/**
 * Web Monitor kit for Next.js: pre-aggregated server metrics.
 *
 * Route responses, server actions and business events are counted here, per
 * name and per minute, and sent with the next batch as one small item each:
 * counts, fixed-bucket histograms and capped maps. Nothing per request is
 * kept, so memory stays bounded however busy the site is, and the monitor
 * stores rollups instead of raw rows.
 *
 * State lives on globalThis: Next.js bundles instrumentation and app code
 * separately, and both must share one aggregator.
 */

export type Feature = "routes" | "health" | "actions" | "events";

const FEATURE_ENV: Record<Feature, string> = {
  routes: "WEB_MONITOR_ROUTE_METRICS",
  health: "WEB_MONITOR_SERVER_HEALTH",
  actions: "WEB_MONITOR_ACTIONS",
  events: "WEB_MONITOR_EVENTS",
};

/** Each feature is on unless its variable is "false": a kill switch per feature. */
export function featureOn(feature: Feature) {
  return process.env[FEATURE_ENV[feature]] !== "false";
}

// Histogram bucket upper bounds, shared with the monitor (version 1). A value
// goes in the first bucket whose bound is at least the value; larger values
// go in one last bucket. Percentiles are read from the buckets.
export const HIST_VERSION = 1;
export const DURATION_BOUNDS = [10, 25, 50, 75, 100, 150, 200, 300, 400, 600, 800, 1000, 1500, 2000, 3000, 4000, 6000, 8000, 12000, 20000, 30000];
export const SIZE_BOUNDS = [4096, 8192, 16384, 32768, 65536, 131072, 262144, 393216, 524288, 786432, 1048576, 1572864, 2097152, 4194304];

/** Sum, maximum and bucket counts (bucket index → count). */
export type Histogram = { s: number; x: number; h: Record<number, number> };

export function addToHistogram(hist: Histogram, value: number, bounds: number[]) {
  if (!Number.isFinite(value) || value < 0) return;
  let i = bounds.findIndex((b) => value <= b);
  if (i === -1) i = bounds.length;
  hist.s += value;
  if (value > hist.x) hist.x = value;
  hist.h[i] = (hist.h[i] ?? 0) + 1;
}

const emptyHistogram = (): Histogram => ({ s: 0, x: 0, h: {} });

// Limits per minute and per server instance; beyond them names fold into
// "(other)" (routes, actions) or are dropped and counted (events), so a bug
// that makes up names cannot exhaust memory or the monitor's storage.
// Routes Next.js did not name (counted under their path, ids grouped) get a
// small budget of their own, so a site without route names cannot crowd out
// the real route patterns.
const LIMITS = { route: 200, unnamed: 20, action: 100, event: 50 } as const;
const MAX_REASONS = 10;
const MAX_VALUES = 20;
export const OTHER = "(other)";

export type RouteSample = {
  route: string;
  /** False when Next.js gave no route pattern and `route` is the path with ids grouped. */
  named: boolean;
  /** "document" (HTML), "data" (React Server Components payload) or "api" (JSON). */
  variant: "document" | "data" | "api";
  status: number;
  cacheControl?: string;
  /** Next.js's ISR cache answer from the x-nextjs-cache header: HIT, MISS or STALE. */
  nextCache?: string;
  bytes: number;
  ttfbMs?: number;
  durationMs?: number;
  cold: boolean;
  compressed: boolean;
};

type RouteAgg = {
  kind: "route";
  t: number;
  name: string;
  unnamed?: true;
  variant: RouteSample["variant"];
  n: number;
  status: Record<string, number>;
  policy: Record<string, number>;
  cdn: number;
  smax: number;
  swr: number;
  isr: Record<string, number>;
  comp: number;
  cold: number;
  bytes: Histogram;
  ttfb: Histogram;
  dur: Histogram;
};

type ActionAgg = { kind: "action"; t: number; name: string; n: number; fail: number; err: number; dur: Histogram; reasons: Record<string, number> };

type PropAgg = { num?: { s: number; mn: number; mx: number; n: number }; cat?: Record<string, number> };
type EventAgg = { kind: "event"; t: number; name: string; n: number; props: Record<string, PropAgg> };

type Agg = RouteAgg | ActionAgg | EventAgg;

/** Why items were dropped before reaching the monitor; sent with health samples. */
export type DropCounts = { queue: number; names: number; schema: number; retries: number; rejected: number };

type MetricsState = {
  aggs: Map<string, Agg>;
  names: Record<keyof typeof LIMITS, Set<string>>;
  window: number;
  dropped: DropCounts;
};

const store = globalThis as typeof globalThis & { __webMonitorMetrics?: MetricsState };
const emptyDrops = (): DropCounts => ({ queue: 0, names: 0, schema: 0, retries: 0, rejected: 0 });

function state(): MetricsState {
  store.__webMonitorMetrics ??= {
    aggs: new Map(),
    names: { route: new Set(), unnamed: new Set(), action: new Set(), event: new Set() },
    window: 0,
    dropped: emptyDrops(),
  };
  return store.__webMonitorMetrics;
}

const minute = (now = Date.now()) => Math.floor(now / 60_000) * 60_000;

/** The name to count under, within the per-minute limit; null when it must be dropped. */
function admit(kind: keyof typeof LIMITS, name: string, t: number, fold: boolean) {
  const s = state();
  if (s.window !== t) {
    s.window = t;
    for (const set of Object.values(s.names)) set.clear();
  }
  const names = s.names[kind];
  if (names.has(name) || names.size < LIMITS[kind]) {
    names.add(name);
    return name;
  }
  s.dropped.names++;
  return fold ? OTHER : null;
}

function bump(map: Record<string, number>, key: string, cap: number, by = 1) {
  if (key in map || Object.keys(map).length < cap) map[key] = (map[key] ?? 0) + by;
  else map[OTHER] = (map[OTHER] ?? 0) + by;
}

/** Counts one dropped item, for the monitor's own health figures. */
export function noteDropped(reason: keyof DropCounts, count = 1) {
  state().dropped[reason] += count;
}

/** The drop counts since the last call, which resets them. */
export function takeDropCounts(): DropCounts {
  const s = state();
  const out = s.dropped;
  s.dropped = emptyDrops();
  return out;
}

// --- Cache-Control -----------------------------------------------------------

export type CachePolicy = "no-store" | "private" | "no-cache" | "public" | "none";

/**
 * What a Cache-Control header lets a shared cache (the CDN) do. The strictest
 * directive wins: no-store, then private, then no-cache.
 */
export function parseCacheControl(header: string | undefined) {
  const directives = new Map<string, string | true>();
  for (const part of (header ?? "").toLowerCase().split(",")) {
    const [k, v] = part.trim().split("=");
    if (k) directives.set(k.trim(), v === undefined ? true : v.trim().replace(/"/g, ""));
  }
  const seconds = (k: string) => {
    const v = directives.get(k);
    const n = typeof v === "string" ? Number(v) : NaN;
    return Number.isFinite(n) ? n : undefined;
  };
  const sMaxAge = seconds("s-maxage");
  const maxAge = seconds("max-age");
  const policy: CachePolicy = directives.has("no-store")
    ? "no-store"
    : directives.has("private")
      ? "private"
      : directives.has("no-cache")
        ? "no-cache"
        : directives.has("public") || sMaxAge !== undefined || maxAge !== undefined
          ? "public"
          : "none";
  const cdnCacheable = policy === "public" && ((sMaxAge ?? maxAge ?? (directives.has("public") ? 1 : 0)) > 0);
  return { policy, cdnCacheable, sMaxAge, swr: directives.has("stale-while-revalidate") };
}

// --- Recording ---------------------------------------------------------------

export function recordRoute(sample: RouteSample, now = Date.now()) {
  try {
    if (!featureOn("routes")) return;
    const t = minute(now);
    const name = admit(sample.named ? "route" : "unnamed", sample.route, t, true)!;
    const key = `route|${t}|${sample.variant}|${sample.named ? "" : "u"}|${name}`;
    const s = state();
    let agg = s.aggs.get(key) as RouteAgg | undefined;
    if (!agg) {
      agg = {
        kind: "route", t, name, ...(sample.named ? {} : { unnamed: true as const }), variant: sample.variant, n: 0, status: {}, policy: {}, cdn: 0, smax: 0, swr: 0, isr: {}, comp: 0, cold: 0,
        bytes: emptyHistogram(), ttfb: emptyHistogram(), dur: emptyHistogram(),
      };
      s.aggs.set(key, agg);
    }
    const cache = parseCacheControl(sample.cacheControl);
    agg.n++;
    bump(agg.status, `${Math.floor(sample.status / 100)}xx`, 5);
    bump(agg.policy, cache.policy, 5);
    if (cache.cdnCacheable) agg.cdn++;
    if (cache.sMaxAge !== undefined && cache.sMaxAge > 0) agg.smax++;
    if (cache.swr) agg.swr++;
    const isr = sample.nextCache?.toUpperCase();
    if (isr === "HIT" || isr === "MISS" || isr === "STALE") bump(agg.isr, isr, 3);
    if (sample.compressed) agg.comp++;
    if (sample.cold) agg.cold++;
    addToHistogram(agg.bytes, sample.bytes, SIZE_BOUNDS);
    if (sample.ttfbMs !== undefined) addToHistogram(agg.ttfb, sample.ttfbMs, DURATION_BOUNDS);
    if (sample.durationMs !== undefined) addToHistogram(agg.dur, sample.durationMs, DURATION_BOUNDS);
  } catch {
    // Monitoring must never affect the site.
  }
}

export function recordAction(name: string, outcome: "ok" | "fail" | "error", durationMs: number, reason?: string, now = Date.now()) {
  try {
    if (!featureOn("actions")) return;
    const t = minute(now);
    const admitted = admit("action", name, t, true)!;
    const key = `action|${t}|${admitted}`;
    const s = state();
    let agg = s.aggs.get(key) as ActionAgg | undefined;
    if (!agg) {
      agg = { kind: "action", t, name: admitted, n: 0, fail: 0, err: 0, dur: emptyHistogram(), reasons: {} };
      s.aggs.set(key, agg);
    }
    agg.n++;
    if (outcome === "fail") agg.fail++;
    if (outcome === "error") agg.err++;
    addToHistogram(agg.dur, durationMs, DURATION_BOUNDS);
    if (outcome !== "ok" && reason) bump(agg.reasons, reason, MAX_REASONS);
  } catch {
    // Monitoring must never affect the site.
  }
}

/** Properties already checked by events.ts: numbers, booleans and short low-cardinality strings. */
export function recordEvent(name: string, props: Record<string, number | string | boolean>, now = Date.now()) {
  try {
    if (!featureOn("events")) return;
    const t = minute(now);
    const admitted = admit("event", name, t, false);
    if (admitted === null) return;
    const key = `event|${t}|${admitted}`;
    const s = state();
    let agg = s.aggs.get(key) as EventAgg | undefined;
    if (!agg) {
      agg = { kind: "event", t, name: admitted, n: 0, props: {} };
      s.aggs.set(key, agg);
    }
    agg.n++;
    for (const [k, v] of Object.entries(props)) {
      const p = (agg.props[k] ??= {});
      if (typeof v === "number") {
        p.num ??= { s: 0, mn: v, mx: v, n: 0 };
        p.num.s += v;
        p.num.mn = Math.min(p.num.mn, v);
        p.num.mx = Math.max(p.num.mx, v);
        p.num.n++;
      } else {
        bump((p.cat ??= {}), String(v), MAX_VALUES);
      }
    }
  } catch {
    // Monitoring must never affect the site.
  }
}

/** Everything counted so far, as ingest items, emptying the aggregator. */
export function takeMetricItems() {
  const s = state();
  if (!s.aggs.size) return [];
  // "metric." kinds: older monitors ignore kinds they don't know, so new items never break them.
  const items = [...s.aggs.values()].map(({ kind, ...data }) => ({ kind: `metric.${kind}`, data: { v: HIST_VERSION, ...data } }));
  s.aggs.clear();
  return items;
}

/** Whether anything is waiting to be sent. */
export function hasPendingMetrics() {
  return state().aggs.size > 0;
}

// --- Redaction ---------------------------------------------------------------

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
// Bearer and Basic credentials, and long runs of letters and digits that
// contain a digit (session ids, API keys, JWT parts). Runs without a digit
// are kept: they are error codes such as PAYMENT_PROVIDER_UNAVAILABLE.
const TOKEN = /\b(?:bearer|basic)\s+\S+|\b(?=[a-z_-]*\d)[a-z0-9_-]{24,}\b/gi;
const LONG_NUMBER = /\+?\d[\d\s().-]{6,}\d/g;
const NUMBER = /\d+(?:[.,]\d+)?/g;

/**
 * A failure reason safe to store and group: emails, tokens, phone and card
 * numbers removed, other numbers replaced by "#" ("Only 3 left" and "Only 5
 * left" become one reason), at most 80 characters.
 */
export function cleanReason(text: unknown) {
  if (typeof text !== "string") return undefined;
  const cleaned = text
    .replace(EMAIL, "[email]")
    .replace(TOKEN, "[token]")
    .replace(LONG_NUMBER, "[number]")
    .replace(NUMBER, "#")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return cleaned || undefined;
}

// Path segments that are ids, for routes Next.js did not name.
const ID_SEGMENT = /^(?:\d+|[0-9a-f]{8,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** "/orders/123/items" → "/orders/[id]/items", without the query string. */
export function normaliseRoute(path: string) {
  const clean = path.split(/[?#]/)[0] || "/";
  return clean
    .split("/")
    .map((segment) => (ID_SEGMENT.test(segment) ? "[id]" : segment))
    .join("/")
    .slice(0, 200);
}
