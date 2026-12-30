import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The kit's sender: versioned batches with ids, retries with backoff,
// rejected batches dropped, gzip once the monitor accepts it, a cap on sends
// in flight, and never throwing into the site.

const g = globalThis as typeof globalThis & { __webMonitor?: unknown; __webMonitorMetrics?: unknown; __webMonitorHealth?: unknown; __webMonitorHooks?: unknown };

async function load() {
  vi.resetModules();
  const server = await import("../../kit/nextjs/lib/web-monitor/server");
  const metrics = await import("../../kit/nextjs/lib/web-monitor/metrics");
  return { server, metrics };
}

beforeEach(() => {
  for (const k of ["__webMonitor", "__webMonitorMetrics", "__webMonitorHealth", "__webMonitorHooks"] as const) delete g[k];
  vi.stubEnv("WEB_MONITOR_URL", "https://monitor.test");
  vi.stubEnv("WEB_MONITOR_KEY", "site-key");
  vi.stubEnv("WEB_MONITOR_CAPTURE_CONSOLE", "false");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

type Call = { url: string; init: RequestInit };
const answers = (...statuses: (number | Error)[]) => {
  const calls: Call[] = [];
  const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = statuses.length > 1 ? statuses.shift()! : statuses[0];
    if (next instanceof Error) throw next;
    return new Response(null, { status: next, headers: { "X-Web-Monitor-Accept": "gzip" } });
  });
  vi.stubGlobal("fetch", fetchMock);
  return calls;
};
const bodyOf = (c: Call) => {
  const raw = c.init.body as string | Uint8Array;
  return JSON.parse(typeof raw === "string" ? raw : gunzipSync(raw).toString("utf8"));
};

describe("kit sender", () => {
  it("sends server events and metric items in one versioned batch with an id", async () => {
    const calls = answers(202);
    const { server, metrics } = await load();
    server.startWebMonitor();
    server.recordServerError(new Error("db down"), "/products/[slug]");
    metrics.recordAction("addToCart", "ok", 120);
    await server.flushNow();
    expect(calls).toHaveLength(1);
    const body = bodyOf(calls[0]);
    expect(body).toMatchObject({ schema: 2, sdk: "web-monitor-next/2.0.0", source: "server" });
    expect(body.batchId).toMatch(/^[0-9a-f-]{36}$/);
    expect(body.events.map((e: { type?: string; kind?: string }) => e.type ?? e.kind)).toEqual(["server-error", "metric.action"]);
    expect((calls[0].init.headers as Record<string, string>)["X-Web-Monitor-Key"]).toBe("site-key");
  });

  it("retries 5xx and network errors with backoff, keeping the same batch id", async () => {
    const calls = answers(503, new TypeError("fetch failed"), 202);
    const { server, metrics } = await load();
    server.startWebMonitor();
    metrics.recordAction("addToCart", "ok", 10);
    await server.flushNow();
    expect(calls).toHaveLength(3);
    expect(new Set(calls.map((c) => bodyOf(c).batchId)).size).toBe(1);
    expect(server.webMonitorStatus().lastSend).toMatchObject({ ok: true, status: 202 });
  }, 10_000);

  it("drops a batch the monitor rejects, without retrying, and counts it", async () => {
    const calls = answers(400);
    const { server, metrics } = await load();
    server.startWebMonitor();
    metrics.recordEvent("order_placed", { total: 1 });
    await server.flushNow();
    expect(calls).toHaveLength(1);
    expect(metrics.takeDropCounts()).toMatchObject({ rejected: 1 });
  });

  it("gives up after the retries, counts the loss and never throws", async () => {
    const calls = answers(new TypeError("fetch failed"));
    const { server, metrics } = await load();
    server.startWebMonitor();
    metrics.recordEvent("order_placed", { total: 1 });
    await expect(server.flushNow()).resolves.toBeUndefined();
    expect(calls).toHaveLength(3);
    expect(metrics.takeDropCounts()).toMatchObject({ retries: 1 });
  }, 10_000);

  it("gzips large batches once the monitor has said it accepts gzip", async () => {
    const calls = answers(202);
    const { server, metrics } = await load();
    server.startWebMonitor();
    for (let i = 0; i < 60; i++) metrics.recordAction(`action${i}`, "fail", 100, `reason number ${i}`);
    await server.flushNow();
    for (let i = 0; i < 60; i++) metrics.recordAction(`action${i}`, "fail", 100, `reason number ${i}`);
    await server.flushNow();
    const [first, second] = calls;
    expect((first.init.headers as Record<string, string>)["Content-Encoding"]).toBeUndefined();
    expect((second.init.headers as Record<string, string>)["Content-Encoding"]).toBe("gzip");
    expect(bodyOf(second).events).toHaveLength(60);
  });

  it("does not start more sends while three are in flight", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const fetchMock = vi.fn(async () => {
      await gate;
      return new Response(null, { status: 202 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const { server, metrics } = await load();
    server.startWebMonitor();
    const sends = [1, 2, 3, 4].map((i) => {
      metrics.recordAction(`a${i}`, "ok", 1);
      return server.flushNow();
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(fetchMock).toHaveBeenCalledTimes(3);
    release();
    await Promise.all(sends);
    // The fourth action is still queued for the next send.
    expect(metrics.hasPendingMetrics()).toBe(true);
  });
});
