import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// monitorAction() and track(): what they record, what they never record, and
// that a monitoring failure never changes what the site's code sees.

const g = globalThis as typeof globalThis & { __webMonitorMetrics?: unknown; __webMonitorEventSchema?: unknown };

async function load() {
  vi.resetModules();
  const metrics = await import("../../kit/nextjs/lib/web-monitor/metrics");
  const { monitorAction } = await import("../../kit/nextjs/lib/web-monitor/actions");
  const events = await import("../../kit/nextjs/lib/web-monitor/events");
  return { metrics, monitorAction, ...events };
}

beforeEach(() => {
  delete g.__webMonitorMetrics;
  delete g.__webMonitorEventSchema;
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const actionData = (items: { kind: string; data: Record<string, unknown> }[]) => items.find((i) => i.kind === "metric.action")?.data;

describe("monitorAction", () => {
  it("returns the action's result unchanged and counts a success", async () => {
    const { metrics, monitorAction } = await load();
    const result = { ok: true, cart: { id: "c1" } };
    const addToCart = monitorAction("addToCart", async (sku: string, qty: number) => (sku && qty ? result : null));
    await expect(addToCart("SKU-1", 2)).resolves.toBe(result);
    expect(actionData(metrics.takeMetricItems())).toMatchObject({ name: "addToCart", n: 1, fail: 0, err: 0 });
  });

  it("counts a returned { error } as a handled failure with a cleaned reason", async () => {
    const { metrics, monitorAction } = await load();
    const addToCart = monitorAction("addToCart", async () => ({ error: "Only 3 left in stock" }));
    await addToCart();
    await monitorAction("addToCart", async () => ({ ok: false }))();
    await monitorAction("addToCart", async () => ({ success: false, error: { code: "CART_EXPIRED" } }))();
    expect(actionData(metrics.takeMetricItems())).toMatchObject({ n: 3, fail: 3, reasons: { "Only # left in stock": 1, Failed: 1, CART_EXPIRED: 1 } });
  });

  it("rethrows exactly what the action throws and counts it as an error", async () => {
    const { metrics, monitorAction } = await load();
    const boom = new TypeError("cart is undefined");
    const placeOrder = monitorAction("placeOrder", async () => {
      throw boom;
    });
    await expect(placeOrder()).rejects.toBe(boom);
    expect(actionData(metrics.takeMetricItems())).toMatchObject({ name: "placeOrder", err: 1, reasons: { "TypeError: cart is undefined": 1 } });
  });

  it("counts a Next.js redirect as a success and notFound as a handled failure, rethrowing both", async () => {
    const { metrics, monitorAction } = await load();
    const redirect = Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/checkout/thank-you;307;" });
    const notFound = Object.assign(new Error("NEXT_HTTP_ERROR_FALLBACK;404"), { digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
    const forbidden = Object.assign(new Error("NEXT_HTTP_ERROR_FALLBACK;403"), { digest: "NEXT_HTTP_ERROR_FALLBACK;403" });
    const placeOrder = monitorAction("placeOrder", async (kind: string) => {
      throw kind === "redirect" ? redirect : kind === "missing" ? notFound : forbidden;
    });
    await expect(placeOrder("redirect")).rejects.toBe(redirect);
    await expect(placeOrder("missing")).rejects.toBe(notFound);
    await expect(placeOrder("forbidden")).rejects.toBe(forbidden);
    expect(actionData(metrics.takeMetricItems())).toMatchObject({ n: 3, fail: 2, err: 0, reasons: { "Not found": 1, Forbidden: 1 } });
  });

  it("never sends the action's arguments or result", async () => {
    const { metrics, monitorAction } = await load();
    await monitorAction("checkout", async (_card: string, _email: string) => ({ token: "secret-token-value" }))("4242424242424242", "jane@shop.test");
    const json = JSON.stringify(metrics.takeMetricItems());
    expect(json).not.toMatch(/4242|jane|secret-token/);
  });

  it("uses custom failure checks and reasons, still redacted", async () => {
    const { metrics, monitorAction } = await load();
    const pay = monitorAction("pay", async () => ({ status: "declined", by: "ops@shop.test" }), {
      isFailure: (r) => r.status === "declined",
      reason: ({ result }) => `declined by ${result?.by}`,
    });
    await pay();
    expect(actionData(metrics.takeMetricItems())).toMatchObject({ fail: 1, reasons: { "declined by [email]": 1 } });
  });

  it("fails open: a broken failure check or reason never affects the action", async () => {
    const { metrics, monitorAction } = await load();
    const result = { error: "x" };
    const act = monitorAction("act", async () => result, {
      isFailure: () => {
        throw new Error("bad check");
      },
      reason: () => {
        throw new Error("bad reason");
      },
    });
    await expect(act()).resolves.toBe(result);
    vi.spyOn(metrics, "recordAction").mockImplementation(() => {
      throw new Error("recorder down");
    });
    await expect(act()).resolves.toBe(result);
  });

  it("gives names that are not safe a placeholder", async () => {
    const { metrics, monitorAction } = await load();
    await monitorAction("jane@shop.test", async () => 1)();
    expect(actionData(metrics.takeMetricItems())?.name).toBe("unnamed");
  });
});

describe("track", () => {
  it("counts events with sums for numbers and counts for short words", async () => {
    const { metrics, track } = await load();
    track("order_placed", { total: 64.99, items: 3, payment: "Card", gift: true });
    track("order_placed", { total: 20, items: 1, payment: "paypal", gift: false });
    const data = metrics.takeMetricItems().find((i) => i.kind === "metric.event")!.data;
    expect(data).toMatchObject({
      name: "order_placed",
      n: 2,
      props: {
        total: { num: { s: 84.99, mn: 20, mx: 64.99, n: 2 } },
        items: { num: { s: 4 } },
        payment: { cat: { card: 1, paypal: 1 } },
        gift: { cat: { true: 1, false: 1 } },
      },
    });
  });

  it("drops personal and high-cardinality properties, and counts what it dropped", async () => {
    const { metrics, checkEvent } = await load();
    expect(
      checkEvent("order_placed", {
        email: "jane@shop.test",
        customer_id: "c-123",
        shipping_address: "1 Main St",
        card_last4: "4242",
        note: "call jane@shop.test",
        order_ref: "ORD-1234567",
        long: "x".repeat(41),
        total: 10,
        "Bad-Key": 1,
      }),
    ).toEqual({ total: 10 });
    expect(metrics.takeDropCounts().schema).toBe(8);
  });

  it("checks property names word by word, keeping ordinary names that only contain a private word", async () => {
    const { isPrivateName, checkEvent } = await load();
    for (const kept of ["shipping", "shipping_method", "author", "product_name", "plan_name", "description", "customer_type", "zipline", "cardinality"]) {
      expect(isPrivateName(kept), kept).toBe(false);
    }
    for (const dropped of ["email", "e_mail", "customer_email", "phone_number", "shipping_address", "first_name", "name", "username", "customer_id", "user_id", "ip", "ip_address", "card_last4", "password", "session_id", "zip"]) {
      expect(isPrivateName(dropped), dropped).toBe(true);
    }
    expect(checkEvent("order_placed", { total: 64.99, shipping: "express", product_name: "elf bar", first_name: "jane" })).toEqual({
      total: 64.99,
      shipping: "express",
      product_name: "elf bar",
    });
  });

  it("keeps long error codes as action failure reasons", async () => {
    const { metrics, monitorAction } = await load();
    await monitorAction("pay", async () => ({ error: { code: "PAYMENT_PROVIDER_UNAVAILABLE" } }))();
    expect(actionData(metrics.takeMetricItems())).toMatchObject({ reasons: { PAYMENT_PROVIDER_UNAVAILABLE: 1 } });
  });

  it("drops events with unsafe names and never throws", async () => {
    const { metrics, track } = await load();
    expect(() => track("Order Placed!", { total: 1 })).not.toThrow();
    expect(() => track("order_placed", null as never)).not.toThrow();
    expect(() => track(undefined as never)).not.toThrow();
    expect(metrics.takeMetricItems().map((i) => i.data.name)).toEqual(["order_placed"]);
  });

  it("keeps only the events, properties and values a schema allows", async () => {
    const { metrics, track, defineEvents } = await load();
    defineEvents({ order_placed: { total: "number", payment: ["card", "paypal"] } });
    track("order_placed", { total: 50, payment: "cash", items: 2 });
    track("newsletter_signup", {});
    const items = metrics.takeMetricItems();
    expect(items.map((i) => i.data.name)).toEqual(["order_placed"]);
    expect((items[0].data as Record<string, unknown>).props).toEqual({ total: { num: { s: 50, mn: 50, mx: 50, n: 1 } } });
  });
});
