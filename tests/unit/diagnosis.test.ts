import { describe, expect, it } from "vitest";
import { diagnose, type DiagnosisInput } from "@/lib/diagnosis";
import { VITAL_NAMES, type VitalName } from "@/lib/insights";
import type { VitalSummary } from "@/lib/performance";

// "What's slowing this down": which problems are listed, the cause named
// from the breakdown, and the fixes chosen for that cause.

const good: VitalSummary = { p75: 1, samples: 40, rating: "good", split: { good: 1, warn: 0, poor: 0 } };
const summaryWith = (over: Partial<Record<VitalName, Partial<VitalSummary>>>) =>
  Object.fromEntries(VITAL_NAMES.map((n) => [n, { ...good, ...over[n] }])) as Record<VitalName, VitalSummary>;
const slow = (p75: number, rating: "warn" | "poor", samples = 40): Partial<VitalSummary> => ({ p75, rating, samples, split: { good: 0.5, warn: 0.3, poor: 0.2 } });

describe("diagnose", () => {
  it("lists nothing when every vital is good", () => {
    expect(diagnose({ summary: summaryWith({}), breakdown: {} })).toEqual([]);
  });

  it("explains a slow LCP by its biggest part and gives fixes for that part", () => {
    const [issue] = diagnose({
      summary: summaryWith({ LCP: slow(3280, "warn") }),
      breakdown: {
        LCP: { slow: 12, parts: { timeToFirstByte: 400, resourceLoadDelay: 1900, resourceLoadDuration: 600, elementRenderDelay: 100 }, target: "img.hero", url: "https://shop.test/hero.jpg" },
      },
    });
    expect(issue).toMatchObject({ vital: "LCP", rating: "warn", title: "Main content shows late", affected: 0.5 });
    expect(issue.figure).toBe("3.28 s for most visits (good is 2.50 s or less)");
    expect(issue.cause).toContain("63%");
    expect(issue.cause).toContain("waiting to start loading");
    expect(issue.cause).toContain("`img.hero`");
    expect(issue.parts!.map((p) => p.label)).toEqual(["Waiting to start loading", "Downloading the image", "Server response", "Waiting to be drawn"]);
    expect(issue.fixes.join(" ")).toContain("priority");
    expect(issue.note).toBeUndefined();
  });

  it("points LCP at the server issue instead of repeating server fixes", () => {
    const issues = diagnose({
      summary: summaryWith({ LCP: slow(3280, "warn"), FCP: slow(3280, "poor"), TTFB: slow(2790, "poor") }),
      breakdown: {
        LCP: { slow: 10, parts: { timeToFirstByte: 2700, resourceLoadDelay: 100, resourceLoadDuration: 300, elementRenderDelay: 200 } },
        TTFB: { slow: 30, parts: { waitingDuration: 20, dnsDuration: 10, connectionDuration: 60, requestDuration: 2600 } },
      },
    });
    // Poor before needs work, and the server first since the others point to it.
    expect(issues.map((i) => i.vital)).toEqual(["TTFB", "FCP", "LCP"]);
    const lcp = issues.find((i) => i.vital === "LCP")!;
    expect(lcp.fixes[0]).toMatch(/^Fix the server response first \(see "Server is slow to respond"\): it is 82%/);
    const ttfb = issues.find((i) => i.vital === "TTFB")!;
    expect(ttfb.cause).toContain("server building the page");
    expect(ttfb.fixes.join(" ")).toContain("Suspense");
  });

  it("names the slow element and early clicks for INP, and the moving element for CLS", () => {
    const issues = diagnose({
      summary: summaryWith({ INP: slow(340, "warn"), CLS: slow(0.31, "poor") }),
      breakdown: {
        INP: { slow: 8, parts: { inputDelay: 40, processingDuration: 250, presentationDelay: 50 }, target: "button.add-to-cart", loadState: "dom-interactive" },
        CLS: { slow: 9, parts: {}, target: "div.promo-bar", loadState: "complete" },
      },
    });
    const inp = issues.find((i) => i.vital === "INP")!;
    expect(inp.cause).toContain("running the click's code");
    expect(inp.cause).toContain("`button.add-to-cart`");
    expect(inp.cause).toContain("still loading");
    expect(inp.fixes.join(" ")).toContain("useTransition");
    const cls = issues.find((i) => i.vital === "CLS")!;
    expect(cls.cause).toBe("The element that moves most is `div.promo-bar`, and it moves after the page has finished loading (content added late).");
    expect(cls.fixes[0]).toContain("aspect-ratio");
  });

  it("gives general fixes and an early-signal note when there is little data", () => {
    const [issue] = diagnose({ summary: summaryWith({ LCP: slow(3000, "warn", 6) }), breakdown: { LCP: { slow: 2, parts: { timeToFirstByte: 2000 } } } });
    expect(issue.cause).toBeUndefined();
    expect(issue.parts).toBeUndefined();
    expect(issue.fixes.length).toBeGreaterThan(0);
    expect(issue.note).toBe("Based on 6 measured visits, so treat this as an early signal.");
  });

  it("reports heavy JavaScript on its own when INP is still fine, and blocking files under LCP", () => {
    const input: DiagnosisInput = {
      summary: summaryWith({ LCP: slow(3000, "warn") }),
      breakdown: {},
      longTasks: { count: 282, blockingMs: 12380 },
      views: 20,
      files: [{ name: "/_next/static/chunks/vendor.js", kind: "script", count: 9, p75: 1800, bytes: 900_000, blocking: 1 }],
    };
    const issues = diagnose(input);
    const js = issues.find((i) => i.vital === "JS")!;
    expect(js).toMatchObject({ rating: "poor", title: "Heavy JavaScript keeps the page busy" });
    expect(js.figure).toBe("619 ms of blocking per page view (282 long tasks)");
    expect(issues.find((i) => i.vital === "LCP")!.fixes.at(-1)).toContain("`/_next/static/chunks/vendor.js` blocks rendering");
    expect(diagnose({ ...input, views: 200 }).some((i) => i.vital === "JS")).toBe(false);
  });
});
