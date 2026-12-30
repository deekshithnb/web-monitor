import { SpanKind } from "@opentelemetry/api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The Next.js kit's server side on serverless hosts: sending each request's
// data when the request ends, keeping the function alive where the host
// allows it, and the status route that shows how the last send went.

vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), connection: async () => {} }));

const CONTEXT = Symbol.for("@next/request-context");
const g = globalThis as typeof globalThis & { __webMonitor?: unknown; [CONTEXT]?: unknown };

const loadServer = async () => {
  vi.resetModules();
  return import("../../kit/nextjs/lib/web-monitor/server");
};

beforeEach(() => {
  delete g.__webMonitor;
  delete g[CONTEXT];
  for (const k of ["WEB_MONITOR_URL", "WEB_MONITOR_KEY", "WEB_MONITOR_FLUSH", "AWS_LAMBDA_FUNCTION_NAME", "VERCEL", "NETLIFY", "NEXT_PHASE"]) vi.stubEnv(k, "");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  delete g.__webMonitor;
  delete g[CONTEXT];
});

describe("kit status", () => {
  it("says monitoring is off without WEB_MONITOR_URL", async () => {
    const { webMonitorStatus } = await loadServer();
    expect(webMonitorStatus()).toMatchObject({ configured: false, keySet: false, started: false, tracing: false, sends: 0, lastSend: null });
  });

  it("reports the monitor's answer to the last send, without the URL or key", async () => {
    vi.stubEnv("WEB_MONITOR_URL", "https://monitor.test");
    vi.stubEnv("WEB_MONITOR_KEY", "site-secret");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 401 })));
    const server = await loadServer();
    expect(server.startWebMonitor()).toBe(true);
    server.recordServerError(new Error("db down"), "/products/[slug]");
    await server.flushNow();
    const status = server.webMonitorStatus();
    expect(status).toMatchObject({ configured: true, keySet: true, started: true, queued: 0, sends: 1, lastSend: { ok: false, status: 401 } });
    expect(JSON.stringify(status)).not.toMatch(/monitor\.test|site-secret/);
  });

  it("records a send that failed before reaching the monitor", async () => {
    vi.stubEnv("WEB_MONITOR_URL", "https://monitor.test");
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("fetch failed"))));
    const server = await loadServer();
    server.startWebMonitor();
    server.recordServerError(new Error("boom"), "/");
    await server.flushNow();
    expect(server.webMonitorStatus().lastSend).toMatchObject({ ok: false, error: "TypeError" });
    expect(server.webMonitorStatus().lastSend?.status).toBeUndefined();
  });

  it("is served by the status route", async () => {
    vi.stubEnv("WEB_MONITOR_URL", "https://monitor.test");
    vi.resetModules();
    const { GET } = await import("../../kit/nextjs/app/api/web-monitor/status/route");
    const res = await GET();
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toMatchObject({ configured: true, started: false, keepAlive: false });
  });
});

describe("sending on serverless hosts", () => {
  it("sends per request on Lambda, Vercel and Netlify, or as set", async () => {
    const { flushesPerRequest } = await loadServer();
    expect(flushesPerRequest()).toBe(false);
    vi.stubEnv("AWS_LAMBDA_FUNCTION_NAME", "amplify-ssr");
    expect(flushesPerRequest()).toBe(true);
    vi.stubEnv("WEB_MONITOR_FLUSH", "interval");
    expect(flushesPerRequest()).toBe(false);
    vi.stubEnv("AWS_LAMBDA_FUNCTION_NAME", "");
    vi.stubEnv("WEB_MONITOR_FLUSH", "request");
    expect(flushesPerRequest()).toBe(true);
  });

  it("finds the host's waitUntil for the current request", async () => {
    const { requestWaitUntil } = await loadServer();
    expect(requestWaitUntil()).toBeUndefined();
    const waitUntil = vi.fn();
    g[CONTEXT] = { get: () => ({ waitUntil }) };
    const p = Promise.resolve();
    requestWaitUntil()!(p);
    expect(waitUntil).toHaveBeenCalledWith(p);
  });

  it("sends a request's spans when its server span ends, and keeps the function alive for it", async () => {
    vi.resetModules();
    const { FlushOnRequestEnd } = await import("../../kit/nextjs/lib/web-monitor/tracing");
    const { TracerProvider } = await import("@opentelemetry/sdk-trace");
    const inner = { onStart: vi.fn(), onEnd: vi.fn(), forceFlush: vi.fn(async () => {}), shutdown: vi.fn(async () => {}) };
    const tracer = new TracerProvider({ spanProcessors: [new FlushOnRequestEnd(inner)] }).getTracer("test");
    const waitUntil = vi.fn();
    g[CONTEXT] = { get: () => ({ waitUntil }) };

    const request = tracer.startSpan("GET /products/[slug]", { kind: SpanKind.SERVER });
    const call = tracer.startSpan("fetch POST https://mage.shop.test/graphql", { kind: SpanKind.CLIENT });
    call.end();
    // A child span ending does not send yet.
    expect(inner.forceFlush).not.toHaveBeenCalled();
    request.end();
    expect(inner.onEnd).toHaveBeenCalledTimes(2);
    expect(inner.forceFlush).toHaveBeenCalledTimes(1);
    expect(waitUntil).toHaveBeenCalledTimes(1);
    await expect(waitUntil.mock.calls[0][0]).resolves.toBeUndefined();
  });

  it("still sends at request end where the host offers no waitUntil", async () => {
    vi.resetModules();
    const { FlushOnRequestEnd } = await import("../../kit/nextjs/lib/web-monitor/tracing");
    const { TracerProvider } = await import("@opentelemetry/sdk-trace");
    const inner = { onStart: vi.fn(), onEnd: vi.fn(), forceFlush: vi.fn(async () => Promise.reject(new Error("monitor down"))), shutdown: vi.fn(async () => {}) };
    const tracer = new TracerProvider({ spanProcessors: [new FlushOnRequestEnd(inner)] }).getTracer("test");
    // A failed send must not throw into the site.
    expect(() => tracer.startSpan("GET /", { kind: SpanKind.SERVER }).end()).not.toThrow();
    expect(inner.forceFlush).toHaveBeenCalledTimes(1);
  });
});

describe("package route", () => {
  it("answers GET /api/web-monitor/status", async () => {
    vi.stubEnv("WEB_MONITOR_URL", "https://monitor.test");
    vi.resetModules();
    const { GET } = await import("../../packages/next/src/route");
    const { NextRequest } = await import("next/server");
    const res = await GET(new NextRequest("https://shop.test/api/web-monitor/status"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ configured: true });
    expect((await GET(new NextRequest("https://shop.test/api/web-monitor/other"))).status).toBe(404);
  });
});
