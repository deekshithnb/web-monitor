// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The browser script (src/monitor.ts) in a simulated browser: what it
// sends, and what it must never send. Each test loads a fresh copy with its
// own script-tag settings; sends are captured from fetch (sendBeacon is
// absent, so the script falls back to fetch).

type Sent = { type: string; url: string; data: Record<string, unknown>; appId: string; release?: string };
const ENDPOINT = "http://monitor.test/ingest";

let batches: { key?: string; events: Sent[] }[] = [];
let siteRequests: { url: string; headers: Headers }[] = [];
let monitor: typeof import("@/src/monitor");

async function load(attrs: Record<string, string> = {}, opts: { ua?: string } = {}) {
  document.head.innerHTML = "";
  const tag = document.createElement("script");
  const all = { "data-app-id": "shop", "data-env": "production", "data-release": "1.2.3", "data-endpoint": ENDPOINT, "data-key": "k", ...attrs };
  for (const [k, v] of Object.entries(all)) tag.setAttribute(k, v);
  document.head.append(tag);
  if (opts.ua) Object.defineProperty(navigator, "userAgent", { value: opts.ua, configurable: true });
  delete (window as { __WEB_MONITOR_LOADED__?: boolean }).__WEB_MONITOR_LOADED__;
  vi.resetModules();
  monitor = await import("@/src/monitor");
}

const events = () => batches.flatMap((b) => b.events);
const ofType = (t: string) => events().filter((e) => e.type === t);
const send = async () => {
  monitor.flush();
  await new Promise((r) => setTimeout(r, 0));
};

beforeEach(() => {
  batches = [];
  siteRequests = [];
  localStorage.clear();
  sessionStorage.clear();
  history.replaceState(null, "", "/cart?coupon=SECRET");
  (navigator as { sendBeacon?: unknown }).sendBeacon = undefined;
  window.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === ENDPOINT) batches.push(JSON.parse(String(init?.body)));
    else siteRequests.push({ url, headers: new Headers(init?.headers) });
    return new Response(url.includes("fail") ? "no" : "{}", { status: url.includes("fail") ? 502 : 200 });
  }) as typeof fetch;
});
afterEach(() => vi.restoreAllMocks());

describe("browser script", () => {
  it("sends a page view with the tag's settings and no query string", async () => {
    await load();
    await send();
    const pv = ofType("pageview")[0];
    expect(pv).toMatchObject({ appId: "shop", release: "1.2.3", url: "/cart" });
    expect(JSON.stringify(batches)).not.toContain("SECRET");
    expect(batches[0].key).toBe("k");
  });

  it("reports uncaught errors and unhandled rejections", async () => {
    await load();
    window.dispatchEvent(new ErrorEvent("error", { message: "Uncaught TypeError: x is undefined", error: new TypeError("x is undefined"), filename: "https://shop.test/app.js" }));
    window.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason: new Error("promise failed") }));
    await send();
    const errors = ofType("error").map((e) => e.data.message);
    expect(errors).toContain("Uncaught TypeError: x is undefined");
    expect(errors.some((m) => String(m).includes("promise failed"))).toBe(true);
  });

  it("drops noise: cross-origin 'Script error.' and repeats beyond 5", async () => {
    await load();
    window.dispatchEvent(new ErrorEvent("error", { message: "Script error." }));
    for (let i = 0; i < 8; i++) window.dispatchEvent(new ErrorEvent("error", { message: "same thing", error: new Error("same thing") }));
    await send();
    const messages = ofType("error").map((e) => e.data.message);
    expect(messages).not.toContain("Script error.");
    expect(messages.filter((m) => m === "same thing")).toHaveLength(5);
  });

  it("follows ignore rules", async () => {
    await load({ "data-ignore-errors": "ResizeObserver,/^Loading chunk \\d+ failed/" });
    monitor.captureError(new Error("Loading chunk 12 failed"));
    monitor.captureError(new Error("Real problem"));
    await send();
    expect(ofType("error").map((e) => e.data.message)).toEqual(["Error: Real problem"]);
  });

  it("sends nothing before consent, then everything collected", async () => {
    await load({ "data-consent": "required" });
    monitor.captureError(new Error("before consent"));
    await send();
    expect(batches).toHaveLength(0);
    expect(localStorage.length).toBe(0);
    monitor.setConsent(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(ofType("pageview")).toHaveLength(1);
    expect(ofType("error")).toHaveLength(1);
  });

  it("drops everything when consent is refused", async () => {
    await load({ "data-consent": "required" });
    monitor.setConsent(false);
    monitor.captureError(new Error("after refusal"));
    await send();
    expect(batches).toHaveLength(0);
  });

  it("samples performance data but always sends errors and live pings", async () => {
    await load({ "data-sample-rate": "0" });
    monitor.captureError(new Error("still reported"));
    await send();
    expect(ofType("pageview")).toHaveLength(0);
    expect(ofType("error")).toHaveLength(1);
    expect(ofType("presence")).toHaveLength(1);
  });

  it("adds a traceparent header to same-origin requests only, and records failures with it", async () => {
    await load();
    await fetch("/api/cart-fail");
    await fetch("https://other-site.test/api");
    await send();
    const own = siteRequests.find((r) => r.url === "/api/cart-fail")!;
    const tp = own.headers.get("traceparent");
    expect(tp).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    expect(siteRequests.find((r) => r.url.startsWith("https://other-site.test"))!.headers.get("traceparent")).toBeNull();
    const failed = ofType("network").find((e) => e.data.target === "/api/cart-fail");
    expect(failed?.data).toMatchObject({ status: 502, traceId: tp!.split("-")[1] });
  });

  it("keeps one tab id for live pings across page loads, and stores nothing else", async () => {
    await load();
    await send();
    const first = ofType("presence")[0].data.id;
    expect(first).toMatch(/^[0-9a-f]{32}$/);
    expect(sessionStorage.getItem("web-monitor-tab")).toBe(first);
    batches = [];
    await load();
    await send();
    expect(ofType("presence")[0].data.id).toBe(first);
    expect(localStorage.length).toBe(0);
  });

  it("sends no session ids or clicks, even with the old data-sessions setting", async () => {
    await load({ "data-sessions": "true" });
    document.body.innerHTML = `<button id="buy">Add to cart</button>`;
    document.getElementById("buy")!.click();
    await send();
    expect(ofType("click")).toHaveLength(0);
    expect(events().some((e) => "sessionId" in e)).toBe(false);
  });

  it("sends the page load time once the load event has finished", async () => {
    vi.spyOn(performance, "getEntriesByType").mockImplementation((type: string) =>
      type === "navigation" ? ([{ loadEventEnd: 1834.6, domContentLoadedEventEnd: 912.2, type: "navigate" }] as unknown as PerformanceEntryList) : [],
    );
    await load();
    await new Promise((r) => setTimeout(r, 5));
    await send();
    const loads = ofType("pageload");
    expect(loads).toHaveLength(1);
    expect(loads[0]).toMatchObject({ url: "/cart", data: { load: 1835, domContentLoaded: 912, navigationType: "navigate" } });
  });

  it("sends no page load time when the browser has none", async () => {
    vi.spyOn(performance, "getEntriesByType").mockImplementation(() => [{ loadEventEnd: 0 }] as unknown as PerformanceEntryList);
    await load();
    await new Promise((r) => setTimeout(r, 5));
    await send();
    expect(ofType("pageload")).toHaveLength(0);
  });

  it("stays silent for bots", async () => {
    await load({}, { ua: "Mozilla/5.0 (compatible; Googlebot/2.1)" });
    monitor.captureError(new Error("bot error"));
    await send();
    expect(batches).toHaveLength(0);
    Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0", configurable: true });
  });
});
