import { beforeEach, describe, expect, it } from "vitest";
import { getPerformance, getRoutePerformance, parsePerformanceParams } from "@/lib/performance";
import { useTestDb } from "../helpers/db";
import { ingest, vital } from "../helpers/seed";

// The breakdown behind "What's slowing this down", on vitals sent through
// the ingest path with the attribution the browser script adds.

const db = useTestDb("diagnosis");
beforeEach(() => db.clear());

const withAttribution = (name: string, value: number, attribution: Record<string, unknown>, url = "/products/elf-bar") => ({
  ...vital(name, value, { url }),
  data: { name, value, attribution },
});

const lcp = (value: number, ttfb: number, target = "img.hero") =>
  withAttribution("LCP", value, { target, url: "https://shop.test/hero.jpg?v=2", timeToFirstByte: ttfb, resourceLoadDelay: 200, resourceLoadDuration: 300, elementRenderDelay: 100 });

describe("slow-visit breakdown", () => {
  it("takes the median of each part over slow samples only, with the usual element", async () => {
    await ingest([
      lcp(3200, 2500),
      lcp(3400, 2700),
      lcp(3000, 2300, "h1.title"),
      lcp(3600, 2900),
      // Fast samples are left out, so they do not hide the cause.
      lcp(1200, 100),
      lcp(1100, 90),
      withAttribution("INP", 400, { interactionTarget: "button.add-to-cart", loadState: "complete", inputDelay: 30, processingDuration: 320, presentationDelay: 50 }),
      withAttribution("INP", 90, { interactionTarget: "a.logo", inputDelay: 5, processingDuration: 40, presentationDelay: 20 }),
      withAttribution("CLS", 0.3, { largestShiftTarget: "div.promo-bar", loadState: "complete" }),
    ]);
    const d = await getRoutePerformance({ ...parsePerformanceParams({ range: "24h" }), route: "/products/elf-bar" });
    expect(d.breakdown.LCP).toMatchObject({ slow: 4, target: "img.hero", url: "https://shop.test/hero.jpg" });
    expect(d.breakdown.LCP!.parts.timeToFirstByte).toBeGreaterThanOrEqual(2300);
    expect(d.breakdown.LCP!.parts.timeToFirstByte).toBeLessThanOrEqual(2700);
    expect(d.breakdown.LCP!.parts.resourceLoadDuration).toBe(300);
    expect(d.breakdown.INP).toMatchObject({ slow: 1, target: "button.add-to-cart", loadState: "complete", parts: { processingDuration: 320 } });
    expect(d.breakdown.CLS).toMatchObject({ slow: 1, target: "div.promo-bar", parts: {} });
    expect(d.breakdown.TTFB).toBeUndefined();
  });

  it("is part of the site-wide figures too, with long tasks", async () => {
    await ingest([lcp(3200, 2500), { ...vital("LCP", 0, { url: "/" }), type: "longtask", data: { duration: 250 } }]);
    const d = await getPerformance(parsePerformanceParams({ range: "24h" }));
    expect(d.breakdown.LCP?.slow).toBe(1);
    expect(d.longTasks).toMatchObject({ count: 1, blockingMs: 200 });
  });

  it("is empty without slow samples", async () => {
    await ingest([lcp(1200, 100)]);
    const d = await getPerformance(parsePerformanceParams({ range: "24h" }));
    expect(d.breakdown).toEqual({});
  });
});
