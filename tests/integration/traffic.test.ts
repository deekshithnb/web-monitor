import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalize, writeBatch } from "@/lib/ingest";
import { getLiveNow } from "@/lib/live";
import { getTraffic, parseTrafficParams } from "@/lib/traffic";
import { useTestDb } from "../helpers/db";
import { browserError, pageview, sid, vital } from "../helpers/seed";

// The Traffic page on real data sent through the ingest path: visits by
// channel and source, campaigns, landing pages and countries.

vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), after: vi.fn() }));

const db = useTestDb("traffic");
beforeEach(() => db.clear());

async function send(country: string | undefined, items: Record<string, unknown>[]) {
  await writeBatch(normalize(items, { country }));
}

const landing = (url: string, data: Record<string, unknown> = {}) => ({ ...pageview({ url }), data: { landing: true, referrer: null, ...data } });
const later = (url: string) => ({ ...pageview({ url }), data: {} });
const pageload = (load: number) => ({ ...pageview(), type: "pageload", data: { load, navigationType: "navigate" } });

async function seed() {
  await send("IN", [
    landing("/", { referrer: "https://www.google.co.in/" }),
    landing("/", { referrer: "https://www.google.com/" }),
    landing("/vapes", { referrer: "https://l.facebook.com/" }),
    landing("/vapes", { utm: { source: "klaviyo", medium: "email", campaign: "xmas" } }),
    landing("/sale", { utm: { source: "google", medium: "cpc", campaign: "xmas" } }),
    landing("/sale", { paid: true }),
    // Moves within the site: not visits.
    later("/cart"),
    landing("/cart", { referrer: "https://shop.test/vapes" }),
    pageload(3000),
    vital("LCP", 3000),
    browserError("checkout broken"),
  ]);
  await send("US", [landing("/"), landing("/blog", { referrer: "https://vapingforum.net/thread/1" }), pageload(1000), vital("LCP", 1200)]);
  // Older page views: no landing mark and no country.
  await send(undefined, [pageview(), pageview()]);
}

describe("Traffic page", () => {
  it("counts visits by channel and source, leaving out moves within the site", async () => {
    await seed();
    const t = await getTraffic(parseTrafficParams({ range: "24h" }));
    expect(t.totals.visits).toBe(8);
    expect(Object.fromEntries(t.channels.map((c) => [c.channel, c.visits]))).toEqual({ direct: 1, search: 2, social: 1, email: 1, paid: 2, referral: 1 });
    expect(t.channels.find((c) => c.channel === "search")!.share).toBeCloseTo(2 / 8);
    // Ties are listed by name.
    expect(t.sources.slice(0, 3).map((s) => `${s.channel}:${s.source}`)).toEqual(["direct:", "paid:", "social:facebook.com"]);
    expect(t.sources.map((s) => s.source)).toEqual(expect.arrayContaining(["google.co.in", "google.com", "facebook.com", "klaviyo", "google", "vapingforum.net", ""]));
    expect(t.sources.find((s) => s.source === "facebook.com")).toMatchObject({ channel: "social", visits: 1 });
    expect(t.trend.series.map((s) => s.name).sort()).toEqual(["Direct", "Email", "Other sites", "Paid", "Search", "Social"]);
    expect(t.trend.series.reduce((a, s) => a + s.values.reduce<number>((b, v) => b + (v ?? 0), 0), 0)).toBe(8);
  });

  it("lists campaigns and landing pages", async () => {
    await seed();
    const t = await getTraffic(parseTrafficParams({ range: "24h" }));
    expect(t.campaigns).toEqual(
      expect.arrayContaining([
        { campaign: "xmas", source: "klaviyo", medium: "email", visits: 1 },
        { campaign: "xmas", source: "google", medium: "cpc", visits: 1 },
      ]),
    );
    expect(t.landingPages.slice(0, 3)).toEqual([
      { route: "/", visits: 3, share: 3 / 8 },
      { route: "/sale", visits: 2, share: 2 / 8 },
      { route: "/vapes", visits: 2, share: 2 / 8 },
    ]);
    expect(t.landingPages.map((p) => p.route)).not.toContain("/cart");
  });

  it("compares countries, with visitors without one listed last", async () => {
    await seed();
    const t = await getTraffic(parseTrafficParams({ range: "24h" }));
    expect(t.countries.map((c) => c.country)).toEqual(["IN", "US", null]);
    const [india, us, unknown] = t.countries;
    expect(india).toMatchObject({ name: "India", visits: 6, views: 8, load: 3000, errors: 1 });
    expect(india.lcp).toMatchObject({ p75: 3000, rating: "warn" });
    expect(us).toMatchObject({ name: "United States", visits: 2, views: 2, load: 1000, errors: 0 });
    expect(unknown).toMatchObject({ name: "Unknown", visits: 0, views: 2 });
    expect(t.totals).toMatchObject({ views: 12, countries: 2 });
  });

  it("is empty without data", async () => {
    const t = await getTraffic(parseTrafficParams({ range: "1h" }));
    expect(t.totals).toEqual({ visits: 0, views: 0, countries: 0 });
    expect(t.channels.every((c) => c.visits === 0 && c.share === 0)).toBe(true);
    expect(t.countries).toEqual([]);
    expect(t.trend.series).toEqual([]);
  });

  it("shows live visitors by country", async () => {
    const presence = (n: number) => ({ ...pageview(), type: "presence", data: { id: sid(n) } });
    await send("IN", [presence(1), presence(2)]);
    await send("US", [presence(3)]);
    await send(undefined, [presence(4)]);
    const live = await getLiveNow("all");
    expect(live.total).toBe(4);
    expect(live.countries).toEqual([
      { country: "IN", count: 2 },
      { country: "US", count: 1 },
    ]);
  });
});

describe("POST /ingest: visitor country", () => {
  const KEY = "test-ingest-key";
  beforeEach(() => vi.stubEnv("INGEST_KEY", KEY));
  afterEach(() => vi.unstubAllEnvs());

  const post = async (headers: Record<string, string>, body: Record<string, unknown> = {}) => {
    const { POST } = await import("@/app/api/ingest/route");
    const res = await POST(new Request("http://monitor.test/api/ingest", { method: "POST", headers, body: JSON.stringify({ key: KEY, events: [pageview()], ...body }) }));
    expect(res.status).toBe(202);
    return (await db.store.events.findOne({}, { sort: { _id: -1 } }))!.country;
  };

  it("stores the country the site's route forwarded, or the platform's for a direct browser request", async () => {
    expect(await post({ "X-Web-Monitor-Key": KEY, "X-Web-Monitor-Country": "de" })).toBe("DE");
    expect(await post({ "X-Vercel-IP-Country": "IN" })).toBe("IN");
  });

  it("never takes a country from the body, or a server's own", async () => {
    expect(await post({}, { country: "FR" })).toBeUndefined();
    expect(await post({ "X-Web-Monitor-Key": KEY, "X-Vercel-IP-Country": "US" })).toBeUndefined();
  });
});
