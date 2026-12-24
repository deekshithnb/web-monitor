import { beforeEach, describe, expect, it } from "vitest";
import { getDevices, parseDeviceParams, splitBrowser } from "@/lib/devices";
import { normalize, writeBatch } from "@/lib/ingest";
import { getLiveDevices, getLiveNow } from "@/lib/live";
import { MIN, useTestDb } from "../helpers/db";
import { browserError, pageview, sid, vital } from "../helpers/seed";

// The Devices page and live per-device figures, on real data sent through
// the ingest path with a batch-level client, as the browser script sends it.

const db = useTestDb("devices");
beforeEach(() => db.clear());

const PHONE = { browser: "Safari 17", os: "iOS", osVersion: "17", device: "mobile" };
const DESKTOP = { browser: "Chrome 131", os: "Windows", osVersion: "10/11", device: "desktop" };

async function send(client: Record<string, string> | undefined, items: Record<string, unknown>[]) {
  await writeBatch(normalize(items, client ? { client } : {}));
}

const pageload = (load: number, navigationType = "navigate", o: { ts?: number } = {}) => ({
  ...pageview(o),
  type: "pageload",
  data: { load, navigationType },
});
const presence = (n: number) => ({ ...pageview(), type: "presence", data: { id: sid(n) } });

async function seed() {
  await send(PHONE, [
    ...Array.from({ length: 6 }, () => ({ ...pageview(), data: {} })),
    pageload(3000),
    pageload(5000),
    pageload(4000, "reload"),
    vital("LCP", 3000),
    vital("LCP", 3800),
    browserError("checkout button broken"),
  ]);
  await send(DESKTOP, [...Array.from({ length: 3 }, () => ({ ...pageview(), data: {} })), pageload(1000), vital("LCP", 1500)]);
  // Page views from scripts before 2.7: browser and OS only.
  await send(undefined, [pageview(), { ...pageview(), data: { browser: "Chrome 120", os: "Android" } }]);
}

describe("Devices page", () => {
  it("splits page views, visits and performance by device", async () => {
    await seed();
    const d = await getDevices(parseDeviceParams({ range: "24h" }));
    const mobile = d.devices.find((r) => r.device === "mobile")!;
    const desktop = d.devices.find((r) => r.device === "desktop")!;
    // Older page views count by their OS: Android as mobile, Windows as desktop.
    expect(mobile).toMatchObject({ views: 7, visits: 2, errors: 1 });
    expect(desktop).toMatchObject({ views: 4, visits: 1, errors: 0 });
    expect(mobile.share).toBeCloseTo(7 / 11);
    expect(mobile.load!).toBeGreaterThan(desktop.load!);
    expect(mobile.vitals.LCP).toMatchObject({ samples: 2, rating: "warn" });
    expect(desktop.vitals.LCP).toMatchObject({ p75: 1500, rating: "good" });
    // Every device type is listed, with or without data; "unknown" only with data.
    expect(d.devices.map((r) => r.device)).toEqual(["mobile", "tablet", "desktop"]);
    expect(d.devices[1]).toMatchObject({ views: 0, share: 0, load: null });
    expect(d.totals).toEqual({ views: 11, visits: 3 });
    expect(d.trend.series.map((s) => s.name).sort()).toEqual(["Desktop", "Mobile"]);
  });

  it("lists browsers, operating systems and their versions", async () => {
    await seed();
    const d = await getDevices(parseDeviceParams({ range: "24h" }));
    expect(d.browsers.map((b) => [b.name, b.views])).toEqual([
      ["Safari", 6],
      ["Chrome", 5],
    ]);
    expect(d.browsers[0]).toMatchObject({ errors: 1, lcp: { rating: "warn" } });
    expect(d.browsers[1].load).toBe(1000);
    expect(d.browserVersions).toEqual([
      { name: "Safari 17", views: 6 },
      { name: "Chrome 131", views: 4 },
      { name: "Chrome 120", views: 1 },
    ]);
    expect(d.os.map((o) => [o.name, o.views])).toEqual([
      ["iOS", 6],
      ["Windows", 4],
      ["Android", 1],
    ]);
    expect(d.osVersions).toContainEqual({ name: "Windows 10/11", views: 3 });
    expect(d.osVersions).toContainEqual({ name: "iOS 17", views: 6 });
  });

  it("limits the browser and OS tables to the chosen device", async () => {
    await seed();
    const d = await getDevices(parseDeviceParams({ range: "24h", device: "mobile" }));
    expect(d.device).toBe("mobile");
    expect(d.browsers.map((b) => [b.name, b.views])).toEqual([
      ["Safari", 6],
      ["Chrome", 1],
    ]);
    expect(d.browsers[0].share).toBeCloseTo(6 / 7);
    // The device comparison still shows every device.
    expect(d.devices.find((r) => r.device === "desktop")?.views).toBe(4);
    expect(parseDeviceParams({ device: "fridge" }).device).toBe("all");
  });

  it("splits a browser name from its major version", () => {
    expect(splitBrowser("Samsung Internet 25")).toEqual({ family: "Samsung Internet", version: "25" });
    expect(splitBrowser("Other")).toEqual({ family: "Other", version: undefined });
    expect(splitBrowser("Chrome", "131")).toEqual({ family: "Chrome", version: "131" });
    expect(splitBrowser(null).family).toBe("Unknown");
  });
});

describe("Live by device", () => {
  it("counts visitors on the site now per device", async () => {
    await send(PHONE, [presence(1), presence(2)]);
    await send(DESKTOP, [presence(3)]);
    expect((await getLiveNow("all")).devices).toEqual({ mobile: 2, tablet: 0, desktop: 1, unknown: 0 });
  });

  it("shows the last 15 minutes of performance per device", async () => {
    await seed();
    await send(PHONE, [presence(1), { ...pageview({ ts: Date.now() - 20 * MIN }), data: {} }]);
    const live = await getLiveDevices("all");
    expect(live.windowMinutes).toBe(15);
    const mobile = live.devices.find((r) => r.device === "mobile")!;
    // The page view from 20 minutes ago is outside the window.
    expect(mobile).toMatchObject({ visitors: 1, pageViews: 6, errors: 1, vitals: { LCP: { rating: "warn" } } });
    expect(mobile.load).not.toBeNull();
    expect(live.devices.find((r) => r.device === "desktop")).toMatchObject({ visitors: 0, pageViews: 3, vitals: { LCP: { p75: 1500, rating: "good" } } });
    // Older page views without a device are listed apart.
    expect(live.devices.find((r) => r.device === "unknown")?.pageViews).toBe(2);
    expect(live.browsers).toEqual([{ browser: "Safari", os: "iOS", count: 1 }]);
    expect((await getLiveDevices("staging")).devices.every((r) => !r.pageViews)).toBe(true);
  });
});
