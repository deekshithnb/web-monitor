import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Caching headers, size and timing per route, read from real Node responses;
// and server health samples. No storefront change: both start from register().

const g = globalThis as typeof globalThis & { __webMonitorMetrics?: unknown; __webMonitorHealth?: unknown; __webMonitorWarm?: boolean };

let server: Server;
let base = "";
let metrics: typeof import("../../kit/nextjs/lib/web-monitor/metrics");

beforeAll(async () => {
  metrics = await import("../../kit/nextjs/lib/web-monitor/metrics");
  const { startResponseMetrics } = await import("../../kit/nextjs/lib/web-monitor/responses");
  expect(startResponseMetrics()).toBe(true);
  server = createServer((req, res) => {
    if (req.url?.startsWith("/products/")) {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.setHeader("Cache-Control", "private, no-cache, no-store, max-age=0, must-revalidate");
      res.write("<html>".padEnd(30_000, "x"));
      res.end("</html>");
    } else if (req.url === "/blog") {
      res.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "s-maxage=300, stale-while-revalidate", "x-nextjs-cache": "HIT" });
      res.end("<p>cached</p>");
    } else if (req.url === "/api/cart") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ items: [] }));
    } else {
      res.setHeader("Content-Type", "application/javascript");
      res.end("console.log(1)");
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => {
  metrics.takeMetricItems();
});

const routeItems = () => metrics.takeMetricItems().filter((i) => i.kind === "metric.route").map((i) => i.data as Record<string, unknown>);

describe("response figures per route", () => {
  it("notes headers, size and timing of pages, with ids grouped", async () => {
    await (await fetch(`${base}/products/123`)).text();
    await (await fetch(`${base}/products/456?utm=x`)).text();
    await new Promise((r) => setTimeout(r, 20));
    const [item] = routeItems();
    expect(item).toMatchObject({ name: "/products/[id]", variant: "document", n: 2, cdn: 0, policy: { "no-store": 2 }, status: { "2xx": 2 }, cold: 1 });
    const bytes = item.bytes as { s: number };
    expect(bytes.s).toBeGreaterThanOrEqual(60_000);
    expect((item.ttfb as { s: number }).s).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(item)).not.toContain("utm");
  });

  it("counts CDN caching and ISR answers, and API responses apart from pages", async () => {
    await (await fetch(`${base}/blog`)).text();
    await (await fetch(`${base}/api/cart`)).text();
    await new Promise((r) => setTimeout(r, 20));
    const items = routeItems();
    expect(items.find((i) => i.name === "/blog")).toMatchObject({ variant: "document", cdn: 1, smax: 1, swr: 1, isr: { HIT: 1 } });
    expect(items.find((i) => i.name === "/api/cart")).toMatchObject({ variant: "api", n: 1 });
  });

  it("skips static files and server action posts", async () => {
    await (await fetch(`${base}/_next/static/chunk.js`)).text();
    await (await fetch(`${base}/products/9`, { method: "POST", headers: { "next-action": "abc" } })).text();
    await new Promise((r) => setTimeout(r, 20));
    expect(routeItems()).toEqual([]);
  });
});

describe("server health", () => {
  it("samples memory, CPU and event-loop delay, marking the first sample a cold start", async () => {
    delete g.__webMonitorHealth;
    vi.resetModules();
    const health = await import("../../kit/nextjs/lib/web-monitor/health");
    expect(health.startHealth()).toBe(true);
    health.sampleHealth(Date.now() + 1000);
    const queue = (g.__webMonitorHealth as { queue: { kind: string; data: Record<string, unknown> }[] }).queue;
    expect(queue).toHaveLength(2);
    expect(queue[0]).toMatchObject({ kind: "metric.health", data: { cold: true } });
    expect(queue[1].data.cold).toBe(false);
    for (const f of ["rss", "heap", "heapTotal", "up"]) expect(typeof queue[1].data[f]).toBe("number");
    expect(queue[1].data.cpu as number).toBeGreaterThanOrEqual(0);
    expect(queue[1].data.cpu as number).toBeLessThanOrEqual(1);
    expect(queue[1].data.inst).toMatch(/^[a-z0-9]{4,16}$/);
  });

  it("samples again on a send only after 30 seconds, for frozen serverless timers", async () => {
    const health = await import("../../kit/nextjs/lib/web-monitor/health");
    const state = g.__webMonitorHealth as { queue: unknown[]; lastAt: number };
    state.queue.length = 0;
    health.maybeSampleHealth(state.lastAt + 10_000);
    expect(state.queue).toHaveLength(0);
    health.maybeSampleHealth(state.lastAt + 31_000);
    expect(state.queue).toHaveLength(1);
  });

  it("is off with WEB_MONITOR_SERVER_HEALTH=false", async () => {
    delete g.__webMonitorHealth;
    vi.stubEnv("WEB_MONITOR_SERVER_HEALTH", "false");
    vi.resetModules();
    const health = await import("../../kit/nextjs/lib/web-monitor/health");
    expect(health.startHealth()).toBe(false);
    vi.unstubAllEnvs();
  });
});
