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
    expect(b.events[0].data).toMatchObject({ browser: "Chrome 131", os: "Windows" });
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
