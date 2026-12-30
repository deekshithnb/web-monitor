import { afterEach, describe, expect, it, vi } from "vitest";
import { featureOff, granularityFor, quantile, readHealthItem, readRollupItem, rollupId, updateFor, DURATION_BOUNDS, SIZE_BOUNDS } from "@/lib/rollups";
import { cachingGranularity, isPublicRoute, matchesRoute, routeInsights, type RouteCachingRow } from "@/lib/route-caching";
import { healthVerdict, leakSuspicion } from "@/lib/server-health";

// Server metrics on the monitor: reading untrusted items, the rollup
// updates, percentiles from histograms, route insights, the leak check and
// the "our server or the backend" verdict. Pure functions, no database.

afterEach(() => vi.unstubAllEnvs());

const T = Date.now();

describe("reading metric items", () => {
  it("accepts a route item and keeps only known fields", () => {
    const r = readRollupItem(
      "route",
      { v: 1, t: T, name: "/products/[slug]?q=1", variant: "document", n: 3, cdn: 1, policy: { "no-store": 2, public: 1 }, bytes: { s: 900, x: 500, h: { 3: 2, 99: 5, "-1": 1 } }, extra: "dropped" },
      "shop",
      "production",
    )!;
    expect(r).toMatchObject({ kind: "route", app: "shop", env: "production", name: "/products/[slug]", variant: "document", n: 3 });
    expect(r.data.bytes).toEqual({ s: 900, x: 500, h: { 3: 2 } });
    expect(r.data).not.toHaveProperty("extra");
  });

  it("rejects items from another histogram version, without a count or with an unknown type", () => {
    expect(readRollupItem("route", { v: 2, name: "/", variant: "document", n: 1 }, "a", "b")).toBeNull();
    expect(readRollupItem("action", { v: 1, name: "addToCart", n: 0 }, "a", "b")).toBeNull();
    expect(readRollupItem("route", { v: 1, name: "/", variant: "image", n: 1 }, "a", "b")).toBeNull();
  });

  it("keeps map keys safe as MongoDB field names and scrubbed", () => {
    const r = readRollupItem("action", { v: 1, name: "addToCart", n: 2, fail: 2, reasons: { "a.b$c": 1, "card 4242 4242 4242 4242 refused": 1 } }, "a", "b")!;
    expect(Object.keys(r.data.reasons as object).sort()).toEqual(["a_b_c", "card [card] refused"]);
  });

  it("accepts health samples with a valid instance id only", () => {
    expect(readHealthItem({ inst: "abc123", rss: 100, cpu: 3, cold: true }, "a", "b")).toMatchObject({ inst: "abc123", rss: 100, cpu: 1, cold: true });
    expect(readHealthItem({ inst: "../etc", rss: 100 }, "a", "b")).toBeNull();
    expect(readHealthItem({ inst: "abc123" }, "a", "b")).toBeNull();
  });
});

describe("rollup updates", () => {
  it("builds $inc / $max / $min for each kind", () => {
    const route = readRollupItem("route", { v: 1, t: T, name: "/", variant: "document", n: 2, cdn: 1, status: { "2xx": 2 }, dur: { s: 300, x: 200, h: { 4: 1, 6: 1 } } }, "a", "b")!;
    expect(updateFor(route)).toEqual({ $inc: { n: 2, cdn: 1, "status.2xx": 2, "dur.s": 300, "dur.h.4": 1, "dur.h.6": 1 }, $max: { "dur.x": 200 }, $min: {} });
    const event = readRollupItem("event", { v: 1, t: T, name: "order_placed", n: 2, props: { total: { num: { s: 80, n: 2, mn: 20, mx: 60 } }, payment: { cat: { card: 2 } }, Bad: { num: { s: 1, n: 1 } } } }, "a", "b")!;
    expect(updateFor(event)).toEqual({
      $inc: { n: 2, "props.total.s": 80, "props.total.c": 2, "props.payment.v.card": 2 },
      $max: { "props.total.mx": 60 },
      $min: { "props.total.mn": 20 },
    });
  });

  it("names documents by kind, bucket, app, environment, type and name", () => {
    const t = new Date("2026-12-30T10:47:00Z");
    expect(rollupId({ kind: "route", app: "shop", env: "production", variant: "document", name: "/" }, "1h", t)).toBe(
      `route|1h|${Date.parse("2026-12-30T10:00:00Z")}|shop|production|document|/`,
    );
  });

  it("reads 5-minute buckets for the last hour where kept, hourly for a month, daily beyond", () => {
    expect(granularityFor("event", 3600_000)).toBe("5m");
    expect(granularityFor("route", 3600_000)).toBe("1h");
    expect(granularityFor("action", 14 * 86400_000)).toBe("1h");
    expect(granularityFor("health", 90 * 86400_000)).toBe("1d");
  });

  it("turns a feature's intake off with MONITOR_FEATURES_OFF", () => {
    vi.stubEnv("MONITOR_FEATURES_OFF", "events, health");
    expect([featureOff("event"), featureOff("health"), featureOff("route")]).toEqual([true, true, false]);
  });
});

describe("percentiles from histograms", () => {
  it("interpolates inside the bucket and never exceeds the maximum", () => {
    // 10 values in the 100–150 ms bucket (index 5).
    expect(quantile({ h: { 5: 10 }, x: 140 }, 0.5, DURATION_BOUNDS)).toBe(125);
    expect(quantile({ h: { 5: 10 }, x: 140 }, 1, DURATION_BOUNDS)).toBe(140);
    expect(quantile({ h: { 0: 9, 12: 1 }, x: 1400 }, 0.95, DURATION_BOUNDS)).toBeGreaterThan(1000);
    expect(quantile({ h: {} }, 0.5, SIZE_BOUNDS)).toBeNull();
  });
});

const row = (over: Partial<RouteCachingRow>): RouteCachingRow => ({
  route: "/products/[slug]",
  variant: "document",
  unnamed: false,
  requests: 500,
  cdnShare: 0,
  policy: "no-store",
  policyShare: 1,
  sMaxAgeShare: 0,
  swrShare: 0,
  isr: { hit: 0, miss: 0, stale: 0 },
  compressedShare: 1,
  errorShare: 0,
  coldStarts: 0,
  bytesP50: 412 * 1024,
  bytesP95: 600 * 1024,
  ttfbP75: 2800,
  durationP75: 3100,
  previousBytesP50: null,
  ...over,
});

describe("route insights", () => {
  it("flags a public page never cached at the CDN, with what, why, cause and fix", () => {
    const [i] = routeInsights([row({ bytesP50: 100 * 1024 })]);
    expect(i).toMatchObject({ severity: "poor", title: "/products/[slug] is never cached at the CDN · 100.0 KB HTML" });
    expect(i.what).toContain("100% of 500 page responses were sent with `no-store`");
    expect(i.why).toContain("2.80 s to the first byte");
    expect(i.cause).toContain("cookies()");
    expect(i.fix).toContain("export const revalidate = 300");
  });

  it("leaves private pages and small samples alone", () => {
    expect(routeInsights([row({ route: "/checkout", bytesP50: 10_000 }), row({ requests: 5 })])).toEqual([]);
  });

  it("flags missing s-maxage, missing stale-while-revalidate, large HTML, size jumps and frequent ISR rebuilds", () => {
    const titles = routeInsights([
      row({ route: "/collections/[handle]", cdnShare: 0.6, policy: "public", sMaxAgeShare: 0.1, bytesP50: 50_000 }),
      row({ route: "/blog/[slug]", cdnShare: 1, policy: "public", sMaxAgeShare: 1, swrShare: 0, bytesP50: 50_000 }),
      row({ route: "/c/[id]", cdnShare: 1, policy: "public", sMaxAgeShare: 1, swrShare: 1, bytesP50: 600 * 1024, previousBytesP50: 300 * 1024 }),
      row({ route: "/p/[id]", cdnShare: 1, policy: "public", sMaxAgeShare: 1, swrShare: 1, bytesP50: 40_000, isr: { hit: 5, miss: 10, stale: 10 } }),
    ]).map((i) => `${i.severity}: ${i.title}`);
    expect(titles).toEqual([
      "poor: /c/[id] sends 600.0 KB of HTML",
      "warn: /collections/[handle] is cached by browsers but has no CDN lifetime",
      "warn: /c/[id] grew 100% in size",
      "warn: /p/[id] is rebuilt more often than it is served from the ISR cache",
      "info: /blog/[slug] makes visitors wait when the CDN copy expires",
    ]);
  });

  it("reads daily buckets for the table over 2 days, hourly up to that", () => {
    expect(cachingGranularity(3600_000)).toBe("1h");
    expect(cachingGranularity(2 * 86400_000)).toBe("1h");
    expect(cachingGranularity(7 * 86400_000)).toBe("1d");
  });

  it("matches real paths to Next.js route patterns", () => {
    expect(matchesRoute("/products/[slug]", "/products/elf-bar")).toBe(true);
    expect(matchesRoute("/products/[slug]", "/products/elf-bar/reviews")).toBe(false);
    expect(matchesRoute("/docs/[...parts]", "/docs/a/b")).toBe(true);
    expect(matchesRoute("/shop/[[...filters]]", "/shop")).toBe(true);
    expect(matchesRoute("/", "/")).toBe(true);
    expect(isPublicRoute("/account/orders")).toBe(false);
    expect(isPublicRoute("/[slug]")).toBe(true);
  });
});

describe("server health", () => {
  const MB = 1024 * 1024;
  const series = (n: number, everyMin: number, start: number, perStepMB: number, noise = 0) =>
    Array.from({ length: n }, (_, i) => ({ inst: "abc", ts: new Date(T + i * everyMin * 60_000), heap: start + i * perStepMB * MB + (i % 2 ? noise : -noise) }));

  it("suspects a leak only with steady growth over enough time", () => {
    expect(leakSuspicion(series(25, 5, 100 * MB, 3))).toMatchObject({ inst: "abc", growthMB: 72, minutes: 120 });
    // 57 MB of growth stays under the 64 MB needed before saying so.
    expect(leakSuspicion(series(20, 5, 100 * MB, 3))).toBeNull();
    expect(leakSuspicion(series(30, 5, 100 * MB, 3))).toMatchObject({ growthMB: 87, mbPerHour: 36 });
    // Too few samples, too short, flat, or noisy.
    expect(leakSuspicion(series(8, 5, 100 * MB, 10))).toBeNull();
    expect(leakSuspicion(series(20, 1, 100 * MB, 10))).toBeNull();
    expect(leakSuspicion(series(30, 5, 100 * MB, 0))).toBeNull();
    expect(leakSuspicion(series(30, 5, 100 * MB, 3, 200 * MB))).toBeNull();
  });

  it("tells our server struggling apart from slow backend calls and cold starts", () => {
    const base = { samples: 10, eld99Avg: 20, eld99Max: 40, cpuAvg: 0.2, coldShare: 0.01, upstreamP75: 200, upstreamFailShare: 0 };
    expect(healthVerdict(base).map((f) => f.title)).toEqual(["The server looks healthy"]);
    expect(healthVerdict({ ...base, eld99Max: 400 }).map((f) => [f.tone, f.title])).toEqual([["poor", "Our server is struggling"]]);
    expect(healthVerdict({ ...base, upstreamP75: 2400 }).map((f) => [f.tone, f.title])).toEqual([["poor", "The backend services are slow"]]);
    expect(healthVerdict({ ...base, cpuAvg: 0.9, upstreamP75: 2400, coldShare: 0.3 }).map((f) => f.title)).toEqual([
      "Our server is struggling",
      "The backend services are slow",
      "Cold starts slow down some requests",
    ]);
    expect(healthVerdict({ ...base, samples: 0 })).toEqual([]);
  });
});
