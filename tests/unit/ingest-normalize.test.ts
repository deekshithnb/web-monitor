import { describe, expect, it } from "vitest";
import { fingerprint, MAX_ITEMS, normalize, readBody } from "@/lib/ingest";

// The ingest format: what senders post and what gets stored. Pure functions,
// no database.

const browser = (type: string, data: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  type,
  appId: "shop",
  env: "production",
  release: "1.2.3",
  host: "shop.test",
  url: "/cart?coupon=SECRET",
  ts: Date.now(),
  data,
  ...extra,
});

describe("fingerprint (error grouping)", () => {
  const fp = (message: string, stack = "") => fingerprint("browser", "Error", message, stack);

  it("groups messages that differ only in numbers or ids", () => {
    expect(fp("Loading chunk 812 failed")).toBe(fp("Loading chunk 9635 failed"));
    expect(fp("Order 5f2a9c3e7b1d4e6f not found")).toBe(fp("Order 0a1b2c3d4e5f6a7b not found"));
  });

  it("ignores line, column and build hashes in stack frames", () => {
    const a = "Error: x\n    at f (https://shop.test/_next/static/chunks/app-1a2b3c4d5e6f.js:1:200)";
    const b = "Error: x\n    at f (https://shop.test/_next/static/chunks/app-9f8e7d6c5b4a.js:3:999)";
    expect(fp("x", a)).toBe(fp("x", b));
  });

  it("separates different errors and different sources", () => {
    expect(fp("Cannot read properties of undefined")).not.toBe(fp("Payment failed"));
    expect(fingerprint("browser", "Error", "x")).not.toBe(fingerprint("server", "Error", "x"));
    expect(fingerprint("browser", "TypeError", "x")).not.toBe(fingerprint("browser", "RangeError", "x"));
  });

  it("separates the same message from different code", () => {
    const at = (file: string) => `Error: x\n    at f (https://shop.test/${file}.js:1:1)`;
    expect(fp("x", at("cart"))).not.toBe(fp("x", at("checkout")));
  });
});

describe("readBody", () => {
  it("accepts a bare array", () => {
    expect(readBody([{ a: 1 }]).items).toHaveLength(1);
  });

  it("accepts the batch format with a key and defaults", () => {
    const body = readBody({ key: "k", app: "shop", env: "prod", events: [{ a: 1 }, { b: 2 }] });
    expect(body.key).toBe("k");
    expect(body.items).toHaveLength(2);
    expect(body.defaults).toMatchObject({ app: "shop", env: "prod" });
  });
});

describe("normalize: browser script items", () => {
  it("stores page views without the query string and with browser details", () => {
    const b = normalize([browser("pageview", { browser: "Chrome 131", os: "Windows" })], {});
    expect(b.events).toHaveLength(1);
    expect(b.events[0]).toMatchObject({ type: "pageview", app: "shop", env: "production", release: "1.2.3", route: "/cart" });
    expect(b.events[0]).toMatchObject({ browser: "Chrome", browserVersion: "131", os: "Windows" });
  });

  it("keeps only known web vitals with a value", () => {
    const b = normalize(
      [browser("vital", { name: "LCP", value: 2100 }), browser("vital", { name: "FOO", value: 1 }), browser("vital", { name: "CLS" })],
      {},
    );
    expect(b.events.map((e) => e.name)).toEqual(["LCP"]);
  });

  it("groups an error into an issue fingerprint and scrubs it", () => {
    const b = normalize(
      [browser("error", { name: "TypeError", message: "Cannot read 'price' for jane@x.com", stack: "TypeError: x\n    at f (https://shop.test/a.js?v=1:1:1)" })],
      {},
    );
    expect(b.errors).toHaveLength(1);
    expect(b.errors[0].message).toBe("Cannot read 'price' for [email]");
    expect(b.errors[0].stack).not.toContain("?v=1");
    expect(b.errors[0].fingerprint).toMatch(/^[0-9a-f]{16}$/);
  });

  it("marks failed requests and keeps their trace id", () => {
    const traceId = "0123456789abcdef0123456789abcdef";
    const b = normalize(
      [browser("network", { target: "/api/cart?x=1", status: 502, duration: 120, traceId }), browser("network", { target: "/api/ok", status: 200 })],
      {},
    );
    expect(b.events[0]).toMatchObject({ name: "/api/cart", status: 502, ok: false, traceId });
    expect(b.events[1].ok).toBe(true);
  });

  it("stores slow files with a known kind only", () => {
    const b = normalize(
      [browser("resource", { target: "/img/hero.jpg", kind: "image", duration: 1800, bytes: 900000 }), browser("resource", { target: "/x", kind: "weird" })],
      {},
    );
    expect(b.events).toHaveLength(1);
    expect(b.events[0]).toMatchObject({ type: "resource", name: "/img/hero.jpg", durationMs: 1800, value: 900000 });
  });

  it("stores full page load times with DOMContentLoaded and the navigation type", () => {
    const b = normalize([browser("pageload", { load: 2345.6, domContentLoaded: 1200.4, navigationType: "reload" })], {});
    expect(b.events).toHaveLength(1);
    expect(b.events[0]).toMatchObject({ type: "pageload", route: "/cart", durationMs: 2346, data: { domContentLoaded: 1200, navigationType: "reload" } });
  });

  it("rejects impossible page load times and drops bad details", () => {
    const b = normalize(
      [
        browser("pageload", { load: 0 }),
        browser("pageload", { load: -5 }),
        browser("pageload", { load: 11 * 60_000 }),
        browser("pageload", { load: "fast" }),
        browser("pageload", { load: 900, domContentLoaded: 5000, navigationType: "teleport" }),
      ],
      {},
    );
    expect(b.events).toHaveLength(1);
    expect(b.events[0].durationMs).toBe(900);
    // DOMContentLoaded cannot come after the load event; unknown navigation types are dropped.
    expect(b.events[0].data).toBeUndefined();
  });

  it("turns presence pings into live visitors without storing an event", () => {
    const b = normalize([browser("presence", { id: "abcdef0123456789abcdef0123456789" })], {});
    expect(b.events).toHaveLength(0);
    expect(b.presence).toHaveLength(1);
    expect(b.presence[0]).toMatchObject({ app: "shop", env: "production", route: "/cart" });
  });

  it("ignores unknown item types", () => {
    const b = normalize([browser("mystery", {})], {});
    expect(b.events.length + b.errors.length + b.spans.length + b.logs.length).toBe(0);
  });

  it(`reads at most ${MAX_ITEMS} items per batch`, () => {
    const items = Array.from({ length: MAX_ITEMS + 50 }, () => browser("pageview", {}));
    expect(normalize(items, {}).events).toHaveLength(MAX_ITEMS);
  });

  it("uses batch defaults when items leave fields out", () => {
    const b = normalize([{ type: "pageview", url: "/", data: {} }], { app: "fallback", env: "staging", release: "9" });
    expect(b.events[0]).toMatchObject({ app: "fallback", env: "staging", release: "9" });
  });
});

describe("normalize: server items", () => {
  it("stores server errors with their route and kind", () => {
    const b = normalize(
      [{ type: "server-error", appId: "api", env: "production", url: "/orders/:id", ts: Date.now(), data: { name: "TimeoutError", message: "DB timed out", kind: "request" } }],
      {},
    );
    expect(b.errors[0]).toMatchObject({ source: "server", name: "TimeoutError", kind: "request", route: "/orders/:id" });
  });

  it("stores upstream calls as spans", () => {
    const b = normalize(
      [{ type: "server-span", appId: "api", env: "production", ts: Date.now(), data: { name: "Payments: charge", durationMs: 900, ok: false, status: 502 } }],
      {},
    );
    expect(b.spans[0]).toMatchObject({ name: "Payments: charge", upstream: true, ok: false, httpStatus: 502, durationMs: 900 });
  });

  it("stores log lines with their level", () => {
    const b = normalize([{ type: "server-log", appId: "api", env: "production", ts: Date.now(), data: { level: "error", message: "Payment provider returned 502" } }], {});
    expect(b.logs[0]).toMatchObject({ level: "error", message: "Payment provider returned 502", source: "server" });
  });
});

describe("normalize: kit format (kind)", () => {
  it("stores spans with ids, kind and upstream flag", () => {
    const b = normalize(
      [
        {
          kind: "span",
          app: "shop",
          env: "production",
          ts: Date.now(),
          source: "server",
          data: { traceId: "0123456789abcdef0123456789abcdef", spanId: "0123456789abcdef", name: "GET /checkout?x=1", spanKind: "server", durationMs: 40, httpStatus: 200 },
        },
      ],
      {},
    );
    expect(b.spans[0]).toMatchObject({ kind: "server", name: "GET /checkout", httpStatus: 200, spanId: "0123456789abcdef" });
  });

  it("stores errors and logs", () => {
    const b = normalize(
      [
        { kind: "error", app: "shop", env: "production", source: "server", ts: Date.now(), data: { name: "Error", message: "boom" } },
        { kind: "log", app: "shop", env: "production", source: "server", ts: Date.now(), data: { level: "warn", message: "slow" } },
      ],
      {},
    );
    expect(b.errors[0].message).toBe("boom");
    expect(b.logs[0].level).toBe("warn");
  });
});

describe("device, browser and OS", () => {
  const client = { browser: "Samsung Internet 25", os: "Android", osVersion: "14", device: "mobile" };

  it("adds the batch's client to page views, page loads, vitals, errors and live pings", () => {
    const batch = normalize(
      [
        browser("pageview", { referrer: null }),
        browser("pageload", { load: 1800 }),
        browser("vital", { name: "LCP", value: 2100 }),
        browser("error", { message: "boom" }),
        browser("presence", { id: "a".repeat(32) }),
        browser("network", { target: "/api/cart", status: 200, duration: 80 }),
      ],
      { client },
    );
    const fields = { device: "mobile", browser: "Samsung Internet", browserVersion: "25", os: "Android", osVersion: "14" };
    for (const type of ["pageview", "pageload", "vital"]) expect(batch.events.find((e) => e.type === type)).toMatchObject(fields);
    // Kept off the busiest event types to save storage.
    expect(batch.events.find((e) => e.type === "network")).not.toHaveProperty("device");
    expect(batch.errors[0]).toMatchObject({ browser: "Samsung Internet 25", os: "Android", device: "mobile" });
    expect(batch.presence[0]).toMatchObject({ device: "mobile", browser: "Samsung Internet", os: "Android" });
  });

  it("drops device types and OS versions it does not know", () => {
    const [pv] = normalize([browser("pageview", {})], { client: { ...client, device: "fridge", osVersion: "<script>" } }).events;
    expect(pv.device).toBeUndefined();
    expect(pv.osVersion).toBeUndefined();
    expect(pv.browser).toBe("Samsung Internet");
  });

  it("still reads browser and OS from page views of older scripts", () => {
    const [pv] = normalize([browser("pageview", { browser: "Chrome 131", os: "Windows" })], {}).events;
    expect(pv).toMatchObject({ browser: "Chrome", browserVersion: "131", os: "Windows" });
    expect(pv.data).toBeUndefined();
  });

  it("gives server events no browser fields", () => {
    const batch = normalize([browser("server-error", { message: "db down" })], { client });
    expect(batch.errors[0].browser).toBeUndefined();
    expect(batch.errors[0].device).toBeUndefined();
  });
});

describe("landing page views and country", () => {
  it("keeps where a visit came from on its first page view", () => {
    const [pv] = normalize(
      [browser("pageview", { landing: true, referrer: "https://www.google.com/search?q=secret", utm: { source: "google", medium: "cpc", campaign: "x".repeat(150), term: "dropped" }, paid: true })],
      {},
    ).events;
    expect(pv.data).toEqual({ referrer: "https://www.google.com/search", landing: true, utm: { source: "google", medium: "cpc", campaign: "x".repeat(100) }, paid: true });
  });

  it("stores no campaign details on page views that did not start a visit", () => {
    const [later, bare] = normalize([browser("pageview", { utm: { source: "google" }, paid: true }), browser("pageview", { landing: true, utm: "nope" })], {}).events;
    expect(later.data).toBeUndefined();
    expect(bare.data).toEqual({ landing: true });
  });

  it("adds the request's country to browser page views, page loads, vitals, errors and live pings", () => {
    const batch = normalize(
      [
        browser("pageview", {}),
        browser("pageload", { load: 1800 }),
        browser("vital", { name: "LCP", value: 2100 }),
        browser("error", { message: "boom" }),
        browser("presence", { id: "a".repeat(32) }),
        browser("network", { target: "/api/cart", status: 200, duration: 80 }),
        browser("server-error", { message: "db down" }),
      ],
      { country: "IN" },
    );
    for (const type of ["pageview", "pageload", "vital"]) expect(batch.events.find((e) => e.type === type)?.country).toBe("IN");
    expect(batch.events.find((e) => e.type === "network")).not.toHaveProperty("country");
    expect(batch.errors.find((e) => e.source === "browser")?.country).toBe("IN");
    expect(batch.errors.find((e) => e.source === "server")?.country).toBeUndefined();
    expect(batch.presence[0].country).toBe("IN");
    expect(normalize([browser("pageview", {})], { country: "Narnia" }).events[0].country).toBeUndefined();
  });
});

describe("server fetch calls as upstream calls", () => {
  const span = (data: Record<string, unknown>) => ({ kind: "span", app: "shop", env: "production", ts: Date.now(), data: { traceId: "a".repeat(32), durationMs: 120, ...data } });
  const fetchSpan = (name: string, extra: Record<string, unknown> = {}) =>
    span({ spanId: "1".repeat(16), name, spanKind: "client", attrs: { "http.url": name.split(" ")[2], "http.method": name.split(" ")[1], "net.peer.name": "mage.shop.test", "next.span_type": "AppRender.fetch" }, ...extra });

  it("names Next.js fetch spans by method, host and path, with ids grouped", async () => {
    const { outgoingCallName } = await import("@/lib/ingest");
    expect(outgoingCallName("fetch POST https://Mage.Shop.test/graphql", {})).toBe("POST mage.shop.test/graphql");
    expect(outgoingCallName("fetch GET https://api.shop.test/products/12345/reviews", {})).toBe("GET api.shop.test/products/:id/reviews");
    expect(outgoingCallName("fetch GET https://api.shop.test", {})).toBe("GET api.shop.test/");
    expect(outgoingCallName("fetch GET http://localhost:3000/_next/data", { "next.span_type": "NextNodeServer.internalFetch" })).toBeUndefined();
    expect(outgoingCallName("GET /api/cart", {})).toBeUndefined();
  });

  it("marks them as upstream calls with the query string removed", () => {
    const [s] = normalize([fetchSpan("fetch POST https://mage.shop.test/graphql?token=secret")], {}).spans;
    expect(s).toMatchObject({ name: "POST mage.shop.test/graphql", kind: "client", upstream: true });
    expect(JSON.stringify(s)).not.toContain("secret");
  });

  it("leaves server and internal spans alone", () => {
    const spans = normalize([span({ name: "GET /products", spanKind: "server" }), span({ name: "render route", spanKind: "internal" })], {}).spans;
    expect(spans.map((s) => s.upstream)).toEqual([undefined, undefined]);
  });

  it("counts a fetch inside traceUpstream() once, under the named call", () => {
    const spans = normalize(
      [
        fetchSpan("fetch POST https://mage.shop.test/graphql", { parentSpanId: "2".repeat(16) }),
        span({ spanId: "2".repeat(16), name: "Magento: getCart", spanKind: "client", upstream: true, attrs: { "server.address": "mage.shop.test" } }),
      ],
      {},
    ).spans;
    expect(spans.find((s) => s.name === "Magento: getCart")?.upstream).toBe(true);
    expect(spans.find((s) => s.name === "POST mage.shop.test/graphql")?.upstream).toBeUndefined();
  });
});
