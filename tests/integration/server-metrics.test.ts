import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { evaluateRule } from "@/lib/alerts/checks";
import { newRule } from "@/lib/alerts/rules";
import { getEvents, parseEventParams } from "@/lib/business-events";
import { parseFilters } from "@/lib/filters";
import { normalize, writeBatch } from "@/lib/ingest";
import { flushIngestNotes, getIngestStatus } from "@/lib/ingest-status";
import { admit, resetCatalogCache, retentionFor } from "@/lib/rollups";
import { getRouteCaching } from "@/lib/route-caching";
import { getActions } from "@/lib/server-actions";
import { getServerHealth } from "@/lib/server-health";
import { useTestDb } from "../helpers/db";

// Package 2.0 server metrics end to end on a real MongoDB: ingest items →
// rollups (with limits, retries applied once, expiry) → the data behind the
// Performance caching section and the Server, Actions and Events pages →
// alerts. Items are built the way the package's metrics.ts and health.ts send them.

vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), after: vi.fn() }));

const db = useTestDb("server_metrics");
beforeEach(async () => {
  await db.clear();
  resetCatalogCache();
});
afterEach(() => vi.unstubAllEnvs());

const now = Date.now();
const minute = Math.floor(now / 60_000) * 60_000;
const hist = (h: Record<number, number>, s: number, x: number) => ({ s, x, h });

const routeItem = (name: string, over: Record<string, unknown> = {}) => ({
  kind: "metric.route",
  data: {
    v: 1,
    t: minute,
    name,
    variant: "document",
    n: 40,
    status: { "2xx": 40 },
    policy: { "no-store": 40 },
    cdn: 0,
    smax: 0,
    swr: 0,
    isr: {},
    comp: 40,
    cold: 2,
    bytes: hist({ 9: 40 }, 40 * 412_000, 420_000),
    ttfb: hist({ 14: 40 }, 40 * 2800, 2950),
    dur: hist({ 15: 40 }, 40 * 3100, 3900),
    ...over,
  },
});
const actionItem = (name: string, n: number, fail: number, err: number, reasons: Record<string, number> = {}) => ({
  kind: "metric.action",
  data: { v: 1, t: minute, name, n, fail, err, dur: hist({ 6: n }, n * 180, 199), reasons },
});
const eventItem = (name: string, n: number, props: Record<string, unknown> = {}) => ({ kind: "metric.event", data: { v: 1, t: minute, name, n, props } });
const healthItem = (inst: string, over: Record<string, unknown> = {}) => ({
  kind: "metric.health",
  data: { t: now - 60_000, inst, start: now - 600_000, cold: false, up: 600, rss: 300e6, heap: 120e6, heapTotal: 200e6, eld50: 12, eld99: 35, eldMax: 60, cpu: 0.2, drop: { queue: 0, retries: 1 }, queued: 3, sendMs: 80, bytes: 2000, sampleRate: 1, ...over },
});

const send = (items: unknown[], batchId?: string) =>
  writeBatch(normalize(items, { app: "shop", env: "production", source: "server", ...(batchId ? { batchId } : {}) }));

describe("ingest → rollups", () => {
  it("merges items into 5-minute, hourly and daily buckets that expire", async () => {
    await send([actionItem("addToCart", 10, 1, 0, { "Only # left": 1 })]);
    await send([actionItem("addToCart", 5, 0, 1, { "TypeError: x": 1 })]);
    const docs = await db.store.rollups.find({ kind: "action" }).sort({ gran: 1 }).toArray();
    expect(docs.map((d) => d.gran)).toEqual(["1d", "1h", "5m"]);
    for (const d of docs) {
      expect(d).toMatchObject({ name: "addToCart", app: "shop", env: "production", n: 15, fail: 1, err: 1, reasons: { "Only # left": 1, "TypeError: x": 1 } });
      expect(d.expireAt.getTime()).toBeGreaterThan(d.t.getTime() + retentionFor(d.gran) * 86400_000);
    }
    // Routes and health have no 5-minute buckets.
    await send([routeItem("/products/[slug]"), healthItem("abc123")]);
    expect((await db.store.rollups.distinct("gran", { kind: "route" })).sort()).toEqual(["1d", "1h"]);
    expect(await db.store.healthSamples.countDocuments()).toBe(1);
  });

  it("applies a retried batch once", async () => {
    const id = "6f1c2b3a-4d5e-4f70-8a9b-0c1d2e3f4a5b";
    expect(await send([eventItem("order_placed", 3)], id)).toEqual({ duplicate: false, limited: 0 });
    expect(await send([eventItem("order_placed", 3)], id)).toEqual({ duplicate: true, busy: false, limited: 0 });
    const doc = await db.store.rollups.findOne({ kind: "event", gran: "1h" });
    expect(doc?.n).toBe(3);
  });

  it("folds names over a project's limit into (other)", async () => {
    expect(await admit("shop|production", "action", "a", 2)).toEqual({ name: "a", dropped: false });
    expect(await admit("shop|production", "action", "b", 2)).toEqual({ name: "b", dropped: false });
    expect(await admit("shop|production", "action", "c", 2)).toEqual({ name: "(other)", dropped: true });
    expect(await admit("shop|production", "action", "a", 2)).toEqual({ name: "a", dropped: false });
    // The limit holds for another monitor instance, read from the catalog.
    resetCatalogCache();
    expect(await admit("shop|production", "action", "d", 2)).toEqual({ name: "(other)", dropped: true });
  });

  it("loads a project's whole catalog in one query, however many scopes a batch touches", async () => {
    const find = vi.spyOn(db.store.catalog, "find");
    await send([
      actionItem("addToCart", 5, 2, 0, { "Only # left": 1, "Cart not found": 1 }),
      actionItem("applyCoupon", 5, 1, 0, { Expired: 1 }),
      eventItem("order_placed", 2, { payment: { cat: { card: 1, paypal: 1 } }, shipping: { cat: { express: 2 } } }),
    ]);
    expect(find).toHaveBeenCalledTimes(1);
    find.mockRestore();
  });

  it("gives routes without a Next.js pattern their own budget, so they cannot crowd out named routes", async () => {
    const unnamed = Array.from({ length: 35 }, (_, i) => routeItem(`/products/slug-${i}`, { unnamed: true, n: 1 }));
    expect((await send(unnamed)).limited).toBe(5);
    const rows = await db.store.rollups.find({ kind: "route", gran: "1h" }).toArray();
    expect(rows.filter((r) => r.unnamed)).toHaveLength(31);
    expect(rows.find((r) => r.name === "(other)")).toMatchObject({ n: 5, unnamed: true });
    // A named route still gets in.
    await send([routeItem("/products/[slug]")]);
    expect(await db.store.rollups.findOne({ kind: "route", gran: "1h", name: "/products/[slug]" })).toMatchObject({ n: 40 });
  });

  it("leaves out items for a feature switched off on the monitor", async () => {
    vi.stubEnv("MONITOR_FEATURES_OFF", "events");
    const batch = normalize([eventItem("order_placed", 1), actionItem("addToCart", 1, 0, 0)], { app: "shop", env: "production" });
    expect(batch.skipped.featureOff).toBe(1);
    await writeBatch(batch);
    expect(await db.store.rollups.countDocuments({ kind: "event" })).toBe(0);
  });
});

describe("dashboard data", () => {
  it("caching and size per route, with insights", async () => {
    await send([routeItem("/products/[slug]"), routeItem("/checkout", { n: 25 }), routeItem("/blog/[slug]", { policy: { public: 30 }, cdn: 30, smax: 30, swr: 30, n: 30 })]);
    const data = await getRouteCaching(parseFilters({ range: "24h" }));
    expect(data.off).toBe(false);
    const product = data.rows.find((r) => r.route === "/products/[slug]")!;
    expect(product).toMatchObject({ requests: 40, cdnShare: 0, policy: "no-store", coldStarts: 2 });
    expect(product.bytesP50!).toBeGreaterThan(300_000);
    expect(product.ttfbP75!).toBeGreaterThan(2000);
    // The median is read from the size buckets, so it lands inside the 384–512 KB bucket.
    expect(data.insights[0].title).toMatch(/^\/products\/\[slug\] is never cached at the CDN · 4\d\d\.\d KB HTML$/);
    // /checkout is private, so it is not told to cache.
    expect(data.insights.some((i) => i.title.startsWith("/checkout is never cached"))).toBe(false);
    // The route detail page finds the pattern for a real path.
    const detail = await getRouteCaching(parseFilters({ range: "24h" }), "/products/elf-bar");
    expect(detail.rows.map((r) => r.route)).toEqual(["/products/[slug]"]);
  });

  it("reads one daily document per route for long ranges, and labels routes Next.js did not name", async () => {
    await send([routeItem("/products/[slug]"), routeItem("/products/legacy-page", { unnamed: true, n: 25 })]);
    await db.store.rollups.deleteMany({ kind: "route", gran: "1h" });
    expect((await getRouteCaching(parseFilters({ range: "24h" }))).rows).toEqual([]);
    const week = await getRouteCaching(parseFilters({ range: "7d" }));
    expect(week.rows.map((r) => [r.route, r.unnamed, r.requests])).toEqual([
      ["/products/[slug]", false, 40],
      ["/products/legacy-page", true, 25],
    ]);
  });

  it("server health with a verdict and the monitoring's own figures", async () => {
    await send([healthItem("abc123", { cold: true }), healthItem("def456", { eld99: 420, eldMax: 600, cpu: 0.9 })]);
    await send([routeItem("/products/[slug]")]);
    const h = await getServerHealth(parseFilters({ range: "24h" }));
    if (h.off) throw new Error("off");
    expect(h).toMatchObject({ samples: 2, instancesInRange: 2, coldStarts: 1 });
    expect(h.coldShare).toBeCloseTo(2 / 40);
    expect(h.verdict[0].title).toBe("Our server is struggling");
    // Zero counts are not stored.
    expect(h.monitoring.drops).toEqual({ retries: 2 });
    expect(h.chart.memory[0].values.some((v) => v !== null)).toBe(true);
  });

  it("server actions with failure rates, percentiles and reasons", async () => {
    await send([actionItem("addToCart", 100, 4, 2, { "Only # left": 4, "TypeError: x": 2 }), actionItem("applyCoupon", 10, 0, 0)]);
    const a = await getActions(parseFilters({ range: "1h" }));
    if (a.off) throw new Error("off");
    expect(a.rows.map((r) => r.name)).toEqual(["addToCart", "applyCoupon"]);
    expect(a.rows[0]).toMatchObject({ calls: 100, failures: 6, errors: 2, failureRate: 0.06, reasons: [{ reason: "Only # left", count: 4 }, { reason: "TypeError: x", count: 2 }] });
    expect(a.rows[0].p50!).toBeGreaterThan(150);
    expect(a.rows[0].p95!).toBeLessThanOrEqual(199);
    expect(a.totals).toMatchObject({ calls: 110, failures: 6 });
    expect(a.chart.calls.reduce((x, y) => x + y, 0)).toBe(110);
  });

  it("business events with totals, values and conversion", async () => {
    await send([
      eventItem("checkout_started", 50, { items: { num: { s: 120, n: 50, mn: 1, mx: 9 } } }),
      eventItem("order_placed", 20, { total: { num: { s: 1300, n: 20, mn: 20, mx: 140 } }, payment: { cat: { card: 15, paypal: 5 } } }),
    ]);
    const e = await getEvents(parseEventParams({ range: "24h", from: "checkout_started", to: "order_placed" }));
    if (e.off) throw new Error("off");
    const order = e.rows.find((r) => r.name === "order_placed")!;
    expect(order).toMatchObject({ count: 20, previous: 0 });
    expect(order.numbers).toEqual([{ name: "total", sum: 1300, avg: 65, min: 20, max: 140, count: 20 }]);
    expect(order.categories).toEqual([{ name: "payment", values: [{ value: "card", count: 15 }, { value: "paypal", count: 5 }] }]);
    expect(e.conversion?.rate).toBeCloseTo(0.4);
  });
});

describe("alerts", () => {
  it("fires when a server action fails too often", async () => {
    await send([actionItem("addToCart", 40, 4, 0)]);
    const triggers = await evaluateRule(newRule("action_failing"), new Date(now - 3600_000), new Date());
    expect(triggers).toHaveLength(1);
    expect(triggers[0]).toMatchObject({ key: "action:addToCart", title: "Server action failing: addToCart" });
    expect(await evaluateRule(newRule("action_failing", { params: { windowMinutes: 15, minCalls: 10, failurePercent: 20 } }), new Date(), new Date())).toEqual([]);
  });

  it("fires when an event that usually arrives stops", async () => {
    const rule = newRule("event_absent", { params: { eventName: "order_placed", windowMinutes: 30 } });
    // Never seen: no alert.
    expect(await evaluateRule(rule, new Date(), new Date())).toEqual([]);
    // Seen two hours ago, nothing since.
    const earlier = Math.floor((now - 2 * 3600_000) / 60_000) * 60_000;
    await send([{ ...eventItem("order_placed", 12), data: { ...eventItem("order_placed", 12).data, t: earlier } }]);
    const [t] = await evaluateRule(rule, new Date(), new Date());
    expect(t).toMatchObject({ key: "event-absent:order_placed", title: "No order_placed events in the last 30 min" });
    // A fresh order clears it.
    await send([eventItem("order_placed", 1)]);
    expect(await evaluateRule(rule, new Date(), new Date())).toEqual([]);
  });
});

describe("POST /ingest with package 2.0 batches", () => {
  const KEY = "test-ingest-key";
  beforeEach(() => vi.stubEnv("INGEST_KEY", KEY));

  it("accepts gzip, says it does, and counts repeats", async () => {
    const { POST } = await import("@/app/api/ingest/route");
    const body = JSON.stringify({ schema: 2, batchId: "0b1c2d3e-4f50-4617-8899-aabbccddeeff", app: "shop", env: "production", source: "server", events: [eventItem("order_placed", 2)] });
    const post = () =>
      POST(new Request("http://monitor.test/api/ingest", { method: "POST", headers: { "X-Web-Monitor-Key": KEY, "Content-Encoding": "gzip" }, body: gzipSync(body) }));
    const first = await post();
    expect(first.status).toBe(202);
    expect(first.headers.get("x-web-monitor-accept")).toBe("gzip");
    expect((await post()).status).toBe(202);
    expect((await db.store.rollups.findOne({ kind: "event", gran: "1h" }))?.n).toBe(2);
    await flushIngestNotes();
    expect((await getIngestStatus())["duplicate-batch"]?.count).toBe(1);
  });

  it("refuses a gzip body that unpacks past the size limit", async () => {
    const { POST } = await import("@/app/api/ingest/route");
    const bomb = gzipSync(Buffer.alloc(5 * 1024 * 1024, 32));
    const res = await POST(new Request("http://monitor.test/api/ingest", { method: "POST", headers: { "X-Web-Monitor-Key": KEY, "Content-Encoding": "gzip" }, body: bomb }));
    expect(res.status).toBe(413);
  });
});

describe("retried batches arriving early", () => {
  const id = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";

  it("reports a batch busy while another request is writing it, then skips it once done", async () => {
    await db.store.ingestBatches.insertOne({ _id: id, at: new Date(), state: "pending" });
    expect(await send([eventItem("order_placed", 4)], id)).toEqual({ duplicate: false, busy: true, limited: 0 });
    expect(await db.store.rollups.countDocuments({ kind: "event" })).toBe(0);
    await db.store.ingestBatches.updateOne({ _id: id }, { $set: { state: "done" } });
    expect(await send([eventItem("order_placed", 4)], id)).toEqual({ duplicate: true, busy: false, limited: 0 });
  });

  it("takes over a claim left by an attempt that died", async () => {
    await db.store.ingestBatches.insertOne({ _id: id, at: new Date(Date.now() - 5 * 60_000), state: "pending" });
    expect(await send([eventItem("order_placed", 4)], id)).toEqual({ duplicate: false, limited: 0 });
    expect((await db.store.rollups.findOne({ kind: "event", gran: "1h" }))?.n).toBe(4);
    expect((await db.store.ingestBatches.findOne({ _id: id }))?.state).toBe("done");
  });

  it("releases the claim when the write fails, so the retry applies the batch", async () => {
    const spy = vi.spyOn(db.store.rollups, "bulkWrite").mockRejectedValueOnce(new Error("primary stepped down"));
    await expect(send([eventItem("order_placed", 4)], id)).rejects.toThrow("primary stepped down");
    expect(await db.store.ingestBatches.findOne({ _id: id })).toBeNull();
    spy.mockRestore();
    expect(await send([eventItem("order_placed", 4)], id)).toEqual({ duplicate: false, limited: 0 });
    expect((await db.store.rollups.findOne({ kind: "event", gran: "1h" }))?.n).toBe(4);
  });

  it("answers 503 to a retry that arrives while the first copy is being written", async () => {
    vi.stubEnv("INGEST_KEY", "k");
    await db.store.ingestBatches.insertOne({ _id: id, at: new Date(), state: "pending" });
    const { POST } = await import("@/app/api/ingest/route");
    const res = await POST(
      new Request("http://monitor.test/api/ingest", { method: "POST", headers: { "X-Web-Monitor-Key": "k" }, body: JSON.stringify({ batchId: id, events: [eventItem("order_placed", 1)] }) }),
    );
    expect(res.status).toBe(503);
  });
});
