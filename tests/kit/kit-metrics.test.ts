import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The kit's pre-aggregated server metrics: histograms, Cache-Control
// parsing, per-minute aggregation with limits, redaction and route names.

const g = globalThis as typeof globalThis & { __webMonitorMetrics?: unknown; __webMonitorEventSchema?: unknown };
const load = async () => {
  vi.resetModules();
  return import("../../kit/nextjs/lib/web-monitor/metrics");
};

beforeEach(() => {
  delete g.__webMonitorMetrics;
  for (const k of ["WEB_MONITOR_ROUTE_METRICS", "WEB_MONITOR_ACTIONS", "WEB_MONITOR_EVENTS", "WEB_MONITOR_SERVER_HEALTH"]) vi.stubEnv(k, "");
});
afterEach(() => vi.unstubAllEnvs());

const T = Date.parse("2026-12-30T10:00:30Z");
const route = (over: Record<string, unknown> = {}) => ({
  route: "/products/[slug]",
  named: true,
  variant: "document" as const,
  status: 200,
  cacheControl: "private, no-cache, no-store, max-age=0, must-revalidate",
  bytes: 412_000,
  ttfbMs: 2800,
  durationMs: 3100,
  cold: false,
  compressed: false,
  ...over,
});

describe("histograms", () => {
  it("puts values in the first bucket whose bound is at least the value", async () => {
    const { addToHistogram, DURATION_BOUNDS } = await load();
    const h = { s: 0, x: 0, h: {} as Record<number, number> };
    for (const v of [5, 10, 11, 2800, 99_999, -1, Number.NaN]) addToHistogram(h, v, DURATION_BOUNDS);
    expect(h.h).toEqual({ 0: 2, 1: 1, 14: 1, [DURATION_BOUNDS.length]: 1 });
    expect(h.s).toBe(5 + 10 + 11 + 2800 + 99_999);
    expect(h.x).toBe(99_999);
  });
});

describe("Cache-Control", () => {
  it("reads what the CDN may do, strictest directive first", async () => {
    const { parseCacheControl } = await load();
    expect(parseCacheControl("private, no-cache, no-store, max-age=0, must-revalidate")).toMatchObject({ policy: "no-store", cdnCacheable: false });
    expect(parseCacheControl("s-maxage=300, stale-while-revalidate=31535700")).toEqual({ policy: "public", cdnCacheable: true, sMaxAge: 300, swr: true });
    expect(parseCacheControl("public, max-age=60")).toMatchObject({ policy: "public", cdnCacheable: true, swr: false });
    expect(parseCacheControl("public, max-age=0")).toMatchObject({ cdnCacheable: false });
    expect(parseCacheControl("private, max-age=600")).toMatchObject({ policy: "private", cdnCacheable: false });
    expect(parseCacheControl("no-cache")).toMatchObject({ policy: "no-cache" });
    expect(parseCacheControl(undefined)).toMatchObject({ policy: "none", cdnCacheable: false });
  });
});

describe("aggregation", () => {
  it("counts route responses per minute and sends one item per route", async () => {
    const m = await load();
    m.recordRoute(route(), T);
    m.recordRoute(route({ cacheControl: "s-maxage=300, stale-while-revalidate", nextCache: "HIT", bytes: 90_000, cold: true }), T + 1000);
    const items = m.takeMetricItems();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "metric.route",
      data: { v: 1, t: Date.parse("2026-12-30T10:00:00Z"), name: "/products/[slug]", variant: "document", n: 2, cdn: 1, smax: 1, swr: 1, cold: 1, status: { "2xx": 2 }, policy: { "no-store": 1, public: 1 }, isr: { HIT: 1 } },
    });
    expect(m.takeMetricItems()).toEqual([]);
  });

  it("folds routes and actions over the per-minute limit into (other), and drops extra events", async () => {
    const m = await load();
    for (let i = 0; i < 205; i++) m.recordRoute(route({ route: `/r${i}` }), T);
    for (let i = 0; i < 55; i++) m.recordEvent(`event_${i}`, {}, T);
    const items = m.takeMetricItems();
    expect(items.filter((i) => i.kind === "metric.route")).toHaveLength(201);
    expect(items.find((i) => i.data.name === "(other)")?.data).toMatchObject({ n: 5 });
    expect(items.filter((i) => i.kind === "metric.event")).toHaveLength(50);
    expect(m.takeDropCounts().names).toBe(10);
  });

  it("limits routes Next.js did not name separately from named routes", async () => {
    const m = await load();
    for (let i = 0; i < 25; i++) m.recordRoute(route({ route: `/p/slug-${i}`, named: false }), T);
    m.recordRoute(route(), T);
    const items = m.takeMetricItems().map((i) => i.data as Record<string, unknown>);
    const unnamed = items.filter((d) => d.unnamed);
    expect(unnamed).toHaveLength(21);
    expect(unnamed.find((d) => d.name === "(other)")).toMatchObject({ n: 5 });
    expect(items.find((d) => d.name === "/products/[slug]" && !d.unnamed)).toMatchObject({ n: 1 });
  });

  it("caps failure reasons and event values per item", async () => {
    const m = await load();
    for (let i = 0; i < 15; i++) m.recordAction("addToCart", "fail", 100, `reason ${String.fromCharCode(97 + i)}`, T);
    for (let i = 0; i < 25; i++) m.recordEvent("order_placed", { payment: `p${String.fromCharCode(97 + i)}` }, T);
    const items = m.takeMetricItems();
    const action = items.find((i) => i.kind === "metric.action")!.data as unknown as { reasons: Record<string, number> };
    expect(Object.keys(action.reasons)).toHaveLength(11);
    expect(action.reasons["(other)"]).toBe(5);
    const event = items.find((i) => i.kind === "metric.event")!.data as unknown as { props: { payment: { cat: Record<string, number> } } };
    expect(event.props.payment.cat["(other)"]).toBe(5);
  });

  it("records nothing for a feature switched off", async () => {
    vi.stubEnv("WEB_MONITOR_ROUTE_METRICS", "false");
    vi.stubEnv("WEB_MONITOR_EVENTS", "false");
    const m = await load();
    m.recordRoute(route(), T);
    m.recordEvent("order_placed", { total: 1 }, T);
    m.recordAction("addToCart", "ok", 10, undefined, T);
    expect(m.takeMetricItems().map((i) => i.kind)).toEqual(["metric.action"]);
  });
});

describe("redaction and names", () => {
  it("cleans failure reasons of personal data and groups numbers", async () => {
    const { cleanReason } = await load();
    expect(cleanReason("Only 3 left in stock")).toBe("Only # left in stock");
    expect(cleanReason("Card 4242 4242 4242 4242 declined for jane@shop.test")).toBe("Card [number] declined for [email]");
    expect(cleanReason("Bearer abc.def.ghi expired")).toBe("[token] expired");
    expect(cleanReason("out of stock ".repeat(20))!.length).toBe(80);
    // A long run with digits is a token; without digits it is an error code and is kept.
    expect(cleanReason("session a1b2c3d4e5f6a7b8c9d0e1f2a3 expired")).toBe("session [token] expired");
    expect(cleanReason("PAYMENT_PROVIDER_UNAVAILABLE")).toBe("PAYMENT_PROVIDER_UNAVAILABLE");
    expect(cleanReason("insufficient-inventory-for-requested-item")).toBe("insufficient-inventory-for-requested-item");
    expect(cleanReason(42)).toBeUndefined();
    expect(cleanReason("   ")).toBeUndefined();
  });

  it("names routes without ids or query strings", async () => {
    const { normaliseRoute } = await load();
    expect(normaliseRoute("/orders/123/items?x=1")).toBe("/orders/[id]/items");
    expect(normaliseRoute("/carts/9f1c2b3a4d5e6f70")).toBe("/carts/[id]");
    expect(normaliseRoute("")).toBe("/");
  });
});
