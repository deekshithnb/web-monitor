import { describe, expect, it } from "vitest";
import { scrubText, scrubValue, stripQuery, stripUrlQueries } from "@/lib/scrub";

// Personal data must never be stored, whatever a site sends.

describe("scrubText", () => {
  it("replaces email addresses", () => {
    expect(scrubText("Order failed for jane.doe+shop@example.co.uk today")).toBe("Order failed for [email] today");
  });

  it("replaces card numbers that pass the Luhn check", () => {
    expect(scrubText("card 4111 1111 1111 1111 declined")).toBe("card [card] declined");
    expect(scrubText("card 4111-1111-1111-1111")).toBe("card [card]");
  });

  it("keeps long numbers that are not card numbers", () => {
    // Fails the Luhn check, so it is an order id or similar, not a card.
    expect(scrubText("order 1234567812345678")).toBe("order 1234567812345678");
  });

  it("replaces bearer and basic tokens", () => {
    expect(scrubText("Authorization: Bearer eyJhbGciOi.abc-def_123")).toBe("Authorization: Bearer [token]");
    expect(scrubText("basic dXNlcjpwYXNz")).toBe("basic [token]");
  });

  it("removes query strings from URLs inside text", () => {
    expect(scrubText("GET https://shop.test/cart?email=a@b.com&token=x failed")).toBe("GET https://shop.test/cart failed");
  });

  it("caps the length", () => {
    expect(scrubText("x".repeat(5000))).toHaveLength(2000);
    expect(scrubText("x".repeat(50), 10)).toHaveLength(10);
  });
});

describe("stripUrlQueries", () => {
  it("keeps a stack frame's line and column", () => {
    expect(stripUrlQueries("at f (https://shop.test/app.js?v=123:10:5)")).toBe("at f (https://shop.test/app.js:10:5)");
  });

  it("removes query strings from paths without a host", () => {
    expect(stripUrlQueries("GET /api/search?q=jane&page=2 failed")).toBe("GET /api/search failed");
    expect(stripUrlQueries("at f (/_next/static/app.js?v=2:10:5)")).toBe("at f (/_next/static/app.js:10:5)");
    expect(stripUrlQueries("GET /checkout?step=2")).toBe("GET /checkout");
  });

  it("leaves ordinary text with question marks alone", () => {
    expect(stripUrlQueries("Did the order fail? Retry later.")).toBe("Did the order fail? Retry later.");
  });

  it("removes fragments", () => {
    expect(stripUrlQueries("see https://shop.test/page#section")).toBe("see https://shop.test/page");
  });
});

describe("stripQuery", () => {
  it("cuts at ? or #", () => {
    expect(stripQuery("/checkout?step=2")).toBe("/checkout");
    expect(stripQuery("/a#b")).toBe("/a");
    expect(stripQuery("/plain")).toBe("/plain");
  });
});

describe("scrubValue", () => {
  it("scrubs nested objects and arrays", () => {
    const out = scrubValue({ user: { email: "a@b.com" }, list: ["call me at x@y.org"] });
    expect(out).toEqual({ user: { email: "[email]" }, list: ["call me at [email]"] });
  });

  it("strips query strings from URL-like keys, including OpenTelemetry names", () => {
    expect(scrubValue({ url: "/search?q=secret", "http.url": "https://a.test/x?id=1", target: "/t?x=1" })).toEqual({
      url: "/search",
      "http.url": "https://a.test/x",
      target: "/t",
    });
  });

  it("keeps numbers, booleans and null; drops functions and deep nesting", () => {
    expect(scrubValue({ n: 1, b: true, z: null, f: () => 1 })).toEqual({ n: 1, b: true, z: null });
    const deep = { a: { b: { c: { d: { e: { f: { g: "too deep" } } } } } } };
    expect(JSON.stringify(scrubValue(deep))).not.toContain("too deep");
  });

  it("limits arrays and objects to 50 entries", () => {
    const arr = scrubValue(Array.from({ length: 80 }, (_, i) => i)) as unknown[];
    expect(arr).toHaveLength(50);
    const obj = scrubValue(Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`k${i}`, i]))) as object;
    expect(Object.keys(obj)).toHaveLength(50);
  });
});
