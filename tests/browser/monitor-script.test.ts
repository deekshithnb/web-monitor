// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The browser script (src/monitor.ts) in a simulated browser: what it
// sends, and what it must never send. Each test loads a fresh copy with its
// own script-tag settings; sends are captured from fetch (sendBeacon is
// absent, so the script falls back to fetch).

type Sent = { type: string; url: string; data: Record<string, unknown>; appId: string; release?: string };
type Client = { browser: string; os: string; osVersion?: string; device: string };
const ENDPOINT = "http://monitor.test/ingest";

let batches: { key?: string; client?: Client; events: Sent[] }[] = [];
let siteRequests: { url: string; headers: Headers }[] = [];
let monitor: typeof import("@/src/monitor");

async function load(attrs: Record<string, string> = {}, opts: { ua?: string; touchPoints?: number } = {}) {
  document.head.innerHTML = "";
  const tag = document.createElement("script");
  const all = { "data-app-id": "shop", "data-env": "production", "data-release": "1.2.3", "data-endpoint": ENDPOINT, "data-key": "k", ...attrs };
  for (const [k, v] of Object.entries(all)) tag.setAttribute(k, v);
  document.head.append(tag);
  if (opts.ua) Object.defineProperty(navigator, "userAgent", { value: opts.ua, configurable: true });
  Object.defineProperty(navigator, "maxTouchPoints", { value: opts.touchPoints ?? 0, configurable: true });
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

  describe("device, browser and OS", () => {
    const DESKTOP_UA = "Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0";
    afterEach(() => Object.defineProperty(navigator, "userAgent", { value: DESKTOP_UA, configurable: true }));

    const clientFor = async (ua: string, touchPoints = 0) => {
      await load({}, { ua, touchPoints });
      await send();
      return batches.at(-1)!.client;
    };

    it("sends them once per batch, not on each event", async () => {
      await load({}, { ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36" });
      monitor.captureError(new Error("x"));
      await send();
      expect(batches[0].client).toEqual({ browser: "Chrome 131", os: "Windows", osVersion: "10/11", device: "desktop" });
      expect(ofType("pageview")[0].data).not.toHaveProperty("browser");
      expect(ofType("error")[0].data).not.toHaveProperty("os");
    });

    it("tells phones, tablets and desktops apart", async () => {
      expect(await clientFor("Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1")).toEqual({
        browser: "Safari 17",
        os: "iOS",
        osVersion: "17",
        device: "mobile",
      });
      expect(await clientFor("Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36")).toEqual({
        browser: "Samsung Internet 25",
        os: "Android",
        osVersion: "14",
        device: "mobile",
      });
      expect(await clientFor("Mozilla/5.0 (Linux; Android 13; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")).toMatchObject({
        os: "Android",
        device: "tablet",
      });
      expect(await clientFor("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15")).toEqual({
        browser: "Safari 17",
        os: "macOS",
        device: "desktop",
      });
    });

    it("recognises an iPad that asks for the desktop site by its touch screen", async () => {
      const ua = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15";
      expect(await clientFor(ua, 5)).toMatchObject({ os: "iPadOS", device: "tablet" });
    });

    it("names in-app browsers rather than the engine they wrap", async () => {
      expect(
        await clientFor("Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 312.0.0.32.112"),
      ).toMatchObject({ browser: "Instagram 312", device: "mobile" });
      expect(await clientFor("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0")).toMatchObject({
        browser: "Edge 131",
      });
    });
  });
});

describe("where visits come from", () => {
  it("says where the visit came from on its first page view only, without ad click ids", async () => {
    history.replaceState(null, "", "/sale?utm_source=Google&utm_medium=cpc&utm_campaign=xmas&utm_term=secret&gclid=AbC123");
    Object.defineProperty(document, "referrer", { value: "https://www.google.com/", configurable: true });
    await load();
    history.pushState(null, "", "/cart");
    await send();
    // Copies loaded by earlier tests report route changes too, never as a landing.
    const landings = ofType("pageview").filter((p) => p.data.landing);
    expect(landings).toHaveLength(1);
    expect(landings[0]).toMatchObject({ url: "/sale" });
    expect(landings[0].data).toEqual({ landing: true, referrer: "https://www.google.com/", utm: { source: "Google", medium: "cpc", campaign: "xmas" }, paid: true });
    expect(ofType("pageview").filter((p) => p.url === "/cart").every((p) => Object.keys(p.data).length === 0)).toBe(true);
    expect(JSON.stringify(batches)).not.toContain("AbC123");
    expect(JSON.stringify(batches)).not.toContain("secret");
    Object.defineProperty(document, "referrer", { value: "", configurable: true });
  });

  it("marks a visit without a referrer or campaign as direct", async () => {
    await load();
    await send();
    expect(ofType("pageview").find((p) => p.data.landing)?.data).toEqual({ landing: true, referrer: null });
  });
});
