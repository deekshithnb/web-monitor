import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { context, SpanKind, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { TracerProvider } from "@opentelemetry/sdk-trace";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Next.js names the route (next.route) on the request span when the span
// ends, after the response has finished. The response's figures must still
// be counted under the route pattern, not under each real path.

let server: Server;
let base = "";
let metrics: typeof import("../../kit/nextjs/lib/web-monitor/metrics");

beforeAll(async () => {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  const { RequestRegistry } = await import("../../kit/nextjs/lib/web-monitor/tracing");
  const tracer = new TracerProvider({ spanProcessors: [new RequestRegistry()] }).getTracer("test");
  metrics = await import("../../kit/nextjs/lib/web-monitor/metrics");
  const { startResponseMetrics } = await import("../../kit/nextjs/lib/web-monitor/responses");
  startResponseMetrics();
  server = createServer((req, res) => {
    // Like Next.js: the request runs inside its span; the route is set as the span ends.
    tracer.startActiveSpan(`GET ${req.url}`, { kind: SpanKind.SERVER }, (span) => {
      res.setHeader("Content-Type", "text/html");
      res.setHeader("Cache-Control", "private, no-cache, no-store, max-age=0, must-revalidate");
      res.end("<html>product</html>", () => {
        setTimeout(() => {
          span.setAttribute("next.route", "/products/[slug]");
          span.end();
        }, 5);
      });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe("route pattern from the request span", () => {
  it("groups real paths under the pattern Next.js sets when the span ends", async () => {
    expect(trace.getActiveSpan()).toBeUndefined();
    for (const slug of ["elf-bar", "geek-bar", "lost-mary"]) await (await fetch(`${base}/products/${slug}`)).text();
    await new Promise((r) => setTimeout(r, 50));
    const routes = metrics.takeMetricItems().filter((i) => i.kind === "metric.route");
    expect(routes).toHaveLength(1);
    expect(routes[0].data).toMatchObject({ name: "/products/[slug]", n: 3, policy: { "no-store": 3 } });
  });
});
