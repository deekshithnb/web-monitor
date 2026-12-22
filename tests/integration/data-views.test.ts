import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseFilters } from "@/lib/filters";
import { listIssues, parseIssueParams } from "@/lib/issues";
import { getLiveNow } from "@/lib/live";
import { listLogs, parseLogParams } from "@/lib/logs";
import { getMetrics } from "@/lib/metrics";
import { getPerformance, getRoutePerformance, parsePerformanceParams } from "@/lib/performance";
import { releaseDetail, releaseHealth } from "@/lib/releases";
import { createStackResolver, saveSourceMap, SourceMapError } from "@/lib/sourcemaps";
import { ago, MIN, useTestDb } from "../helpers/db";
import { browserError, ingest, pageview, serverError, serverLog, sid, vital } from "../helpers/seed";

// The queries behind the dashboard pages, on real data.

const db = useTestDb("data_views");
beforeEach(() => db.clear());

describe("Issues page", () => {
  it("lists issues and charts their errors, following the filters", async () => {
    await ingest([...Array.from({ length: 3 }, () => browserError("browser bug")), ...Array.from({ length: 2 }, () => serverError("server bug"))]);
    const all = await listIssues(parseIssueParams({ range: "24h", status: "all" }));
    expect(all.issues).toHaveLength(2);
    const total = (l: typeof all) => l.chart.series.reduce((a, s) => a + s.values.reduce<number>((x, v) => x + (v ?? 0), 0), 0);
    expect(total(all)).toBe(5);

    const server = await listIssues(parseIssueParams({ range: "24h", status: "all", source: "server" }));
    expect(server.issues.map((i) => i.title)).toEqual(["Error: server bug"]);
    expect(total(server)).toBe(2);

    const search = await listIssues(parseIssueParams({ range: "24h", status: "all", q: "browser" }));
    expect(total(search)).toBe(3);
  });

  it("follows the status tab", async () => {
    await ingest([browserError("fixed one"), browserError("open one")]);
    await db.store.issues.updateOne({ title: "Error: fixed one" }, { $set: { status: "resolved", resolvedAt: new Date() } });
    const open = await listIssues(parseIssueParams({ range: "24h" }));
    expect(open.issues.map((i) => i.title)).toEqual(["Error: open one"]);
    expect(open.statusCounts).toMatchObject({ open: 1, resolved: 1 });
  });
});

describe("Logs page", () => {
  it("filters by level and source and charts lines by level", async () => {
    await ingest([serverLog("error", "Payment provider returned 502"), serverLog("warn", "Slow search"), serverLog("info", "Checkout started"), browserError("console noise")]);
    const errors = await listLogs(parseLogParams({ range: "24h", level: "error", source: "server" }));
    expect(errors.logs.map((l) => l.message)).toEqual(["Payment provider returned 502"]);
    expect(errors.chart.series.map((s) => s.level)).toEqual(["error"]);

    const all = await listLogs(parseLogParams({ range: "24h", source: "server" }));
    expect(all.total).toBe(3);
    expect(all.chart.series.map((s) => s.level)).toEqual(["error", "warn", "info", "debug"]);

    const search = await listLogs(parseLogParams({ range: "24h", q: "PAYMENT" }));
    expect(search.total).toBe(1);
  });
});

describe("Live now", () => {
  it("counts visitors seen in the last 2 minutes, per page", async () => {
    await ingest([
      { ...pageview({ url: "/cart" }), type: "presence", data: { id: sid(1) } },
      { ...pageview({ url: "/cart" }), type: "presence", data: { id: sid(2) } },
      { ...pageview({ url: "/" }), type: "presence", data: { id: sid(3) } },
    ]);
    await db.store.presence.insertOne({ _id: "shop|production|old", app: "shop", env: "production", route: "/", lastSeen: ago(5 * MIN) });
    const live = await getLiveNow("all");
    expect(live.total).toBe(3);
    expect(live.pages).toEqual([{ route: "/cart", count: 2 }, { route: "/", count: 1 }]);
    expect((await getLiveNow("staging")).total).toBe(0);
  });
});

describe("Releases", () => {
  it("lists releases newest first with their comparison", async () => {
    await ingest(Array.from({ length: 60 }, (_, i) => pageview({ release: "3.0.0", ts: Date.now() - 20 * MIN })));
    await db.store.deploys.updateOne({ release: "3.0.0" }, { $set: { firstSeenAt: ago(20 * MIN) } });
    await ingest([
      ...Array.from({ length: 60 }, (_, i) => pageview({ release: "3.1.0" })),
      ...Array.from({ length: 12 }, (_, i) => browserError("regression", { release: "3.1.0" })),
    ]);
    const rows = await releaseHealth("all");
    expect(rows.map((r) => r.deploy.release)).toEqual(["3.1.0", "3.0.0"]);
    expect(rows[0].previous?.release).toBe("3.0.0");
    expect(rows[0].comparison.verdict).toBe("worse");
    expect(rows[1].comparison.verdict).toBe("same");

    const detail = await releaseDetail({ app: "shop", env: "production", release: "3.1.0" });
    expect(detail?.newIssues.map((i) => i.title)).toEqual(["Error: regression"]);
  });
});

describe("Performance: page load time", () => {
  const pageload = (url: string, load: number, domContentLoaded: number) => ({ ...pageview({ url }), type: "pageload", data: { load, domContentLoaded, navigationType: "navigate" } });

  it("shows each route's load time p75 and sorts by it", async () => {
    await ingest([
      ...[1000, 2000, 3000, 4000, 5000].map((ms) => pageload("/cart", ms, ms / 2)),
      ...Array.from({ length: 4 }, () => pageload("/", 800, 400)),
      pageview({ url: "/cart" }),
      pageview({ url: "/about" }),
    ]);
    const perf = await getPerformance(parsePerformanceParams({ range: "24h" }));
    const byRoute = Object.fromEntries(perf.routes.map((r) => [r.route, r]));
    expect(byRoute["/cart"].load).toEqual({ p75: 4000, domContentLoaded: 2000, samples: 5 });
    expect(byRoute["/"].load).toEqual({ p75: 800, domContentLoaded: 400, samples: 4 });
    // A route with page views but no measured load has no load time.
    expect(byRoute["/about"].load).toBeUndefined();
    // Site-wide: all nine loads together.
    expect(perf.load.samples).toBe(9);
    expect(perf.load.p75).toBe(3000);

    const slowest = await getPerformance(parsePerformanceParams({ range: "24h", sort: "load" }));
    expect(slowest.routes.map((r) => r.route)).toEqual(["/cart", "/", "/about"]);
  });

  it("shows one route's load time on its page", async () => {
    await ingest([pageload("/checkout", 3200, 1500), pageload("/checkout", 3200, 1500), pageload("/", 900, 300)]);
    const route = await getRoutePerformance({ ...parsePerformanceParams({ range: "24h" }), route: "/checkout" });
    expect(route.load).toEqual({ p75: 3200, domContentLoaded: 1500, samples: 2 });
  });

  it("follows the time range", async () => {
    await ingest([pageload("/old", 5000, 2000), { ...pageload("/old", 5000, 2000), ts: Date.now() - 3 * 3_600_000 }]);
    expect((await getPerformance(parsePerformanceParams({ range: "1h" }))).load.samples).toBe(1);
    expect((await getPerformance(parsePerformanceParams({ range: "24h" }))).load.samples).toBe(2);
  });
});

describe("Metrics", () => {
  it("returns aligned series, totals and deploy markers", async () => {
    await ingest([pageview({ release: "4.0.0" }), browserError("x", { release: "4.0.0" }), vital("LCP", 2500, { release: "4.0.0" })]);
    const m = await getMetrics(parseFilters({ range: "1h" }));
    expect(m.errors.every((s) => s.values.length === m.times.length)).toBe(true);
    expect(m.totals).toMatchObject({ errors: 1, pageViews: 1 });
    expect(m.vitals.LCP.samples).toBe(1);
    expect(m.deploys.map((d) => d.release)).toContain("4.0.0");
  });
});

describe("Source maps", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("resolves a minified stack to the original file, line and function", async () => {
    const { build } = await import("esbuild");
    const source = "export function cartTotal(items) {\n  return items.reduce((sum, item) => sum + item.price, 0);\n}\n\nexport function checkout(cart) {\n  throw new Error('Payment failed for ' + cart.id);\n}\n";
    const out = await build({
      stdin: { contents: source, sourcefile: "src/lib/cart.js", loader: "js" },
      bundle: false,
      minify: true,
      sourcemap: "external",
      write: false,
      outfile: "app.js",
      format: "esm",
    });
    const js = out.outputFiles.find((f) => f.path.endsWith(".js"))!.text;
    const map = out.outputFiles.find((f) => f.path.endsWith(".map"))!.contents;
    const column = js.indexOf("throw") + 1;

    await saveSourceMap("shop", "5.0.0", "/_next/static/chunks/app.js", Buffer.from(map));
    const resolve = createStackResolver("shop");
    const result = await resolve(`Error: Payment failed for 42\n    at f (https://cdn.shop.test/_next/static/chunks/app.js?v=1:1:${column})`, "5.0.0");
    expect(result?.mapped).toBe(1);
    expect(result?.frames[1].original).toMatchObject({ source: "src/lib/cart.js", line: 6, functionName: "checkout" });

    // Another release without a map: nothing resolved, the path listed as missing.
    const other = await resolve("Error: x\n    at f (https://shop.test/static/other.js:1:5)", "5.0.0");
    expect(other?.missing).toEqual(["/static/other.js"]);
  });

  it("rejects files that are not source maps", async () => {
    await expect(saveSourceMap("shop", "5.0.0", "/a.js", Buffer.from("not json"))).rejects.toBeInstanceOf(SourceMapError);
    await expect(saveSourceMap("shop", "5.0.0", "/a.js", Buffer.from(JSON.stringify({ version: 2, mappings: "" })))).rejects.toBeInstanceOf(SourceMapError);
  });
});
