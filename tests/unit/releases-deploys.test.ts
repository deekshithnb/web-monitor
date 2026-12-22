import { describe, expect, it } from "vitest";
import { liveAt, parseDeployInput } from "@/lib/deploys";
import { compareReleases, formatRate, percent, type ReleaseStats } from "@/lib/releases";

const stats = (over: Partial<ReleaseStats> = {}): ReleaseStats => ({
  pageViews: 0,
  errors: 0,
  serverErrors: 0,
  requests: 0,
  failedRequests: 0,
  newIssues: 0,
  lcp: null,
  inp: null,
  cls: null,
  ...over,
});

describe("compareReleases", () => {
  it("is too early before enough traffic", () => {
    expect(compareReleases(stats({ pageViews: 10, errors: 5 }), stats({ pageViews: 100, errors: 1 })).verdict).toBe("early");
  });

  it("marks a release worse when browser errors per page view double and pass the minimum", () => {
    const c = compareReleases(stats({ pageViews: 80, errors: 16 }), stats({ pageViews: 80, errors: 2 }));
    expect(c.verdict).toBe("worse");
    expect(c.basis).toBe("pageviews");
    expect(c.rate).toBeCloseTo(0.2);
    expect(c.previousRate).toBeCloseTo(0.025);
    expect(c.reasons[0]).toBe("20.0 browser errors per 100 page views, against 2.5 before (8.0×)");
  });

  it("counts only browser errors per page view", () => {
    // Server errors do not raise the page view rate.
    const c = compareReleases(stats({ pageViews: 100, errors: 40, serverErrors: 39 }), stats({ pageViews: 100, errors: 1 }));
    expect(c.rate).toBeCloseTo(0.01);
    expect(c.verdict).toBe("same");
  });

  it("does not alert on tiny rates even when they double", () => {
    // 0.2 → 0.4 per 100 page views: doubled, but below the 1 per 100 minimum.
    const c = compareReleases(stats({ pageViews: 1000, errors: 4 }), stats({ pageViews: 1000, errors: 2 }));
    expect(c.verdict).not.toBe("worse");
  });

  it("marks a release worse for many new issues alone", () => {
    const c = compareReleases(stats({ pageViews: 80, errors: 1, newIssues: 6 }), stats({ pageViews: 80, errors: 1 }));
    expect(c.verdict).toBe("worse");
    expect(c.reasons.join(" ")).toContain("6 new issues");
  });

  it("marks a release better when errors drop by a third or more", () => {
    expect(compareReleases(stats({ pageViews: 100, errors: 2 }), stats({ pageViews: 100, errors: 10 })).verdict).toBe("better");
  });

  it("uses server requests for apps without browser data", () => {
    const c = compareReleases(stats({ requests: 200, serverErrors: 40 }), stats({ requests: 200, serverErrors: 4 }));
    expect(c.basis).toBe("requests");
    expect(c.verdict).toBe("worse");
  });

  it("does not compare a page view rate with a request rate", () => {
    const c = compareReleases(stats({ pageViews: 100, errors: 30 }), stats({ requests: 100, serverErrors: 1 }));
    expect(c.previousRate).toBeNull();
    expect(c.verdict).toBe("same");
  });

  it("follows custom thresholds", () => {
    const cur = stats({ pageViews: 80, errors: 6 });
    const prev = stats({ pageViews: 80, errors: 4 });
    expect(compareReleases(cur, prev).verdict).not.toBe("worse");
    expect(compareReleases(cur, prev, { factor: 1, minRatePercent: 1 }).verdict).toBe("worse");
  });
});

describe("formatRate", () => {
  it("shows page view rates per 100 page views and request rates as a share", () => {
    expect(formatRate("pageviews", 0.031)).toBe("3.1 per 100 page views");
    expect(formatRate("requests", 0.2)).toBe("20%");
    expect(formatRate(null, null)).toBe("—");
  });
});

describe("percent", () => {
  it("formats shares", () => {
    expect(percent(0.025)).toBe("2.5%");
    expect(percent(0.2)).toBe("20%");
    expect(percent(null)).toBe("—");
  });
});

describe("parseDeployInput", () => {
  it("needs app, env and release", () => {
    expect(parseDeployInput({ app: "shop", env: "production" })).toBe("app, env and release are required");
    expect(parseDeployInput("x")).toBe("Body must be a JSON object");
  });

  it("accepts appId, trims and limits fields", () => {
    const d = parseDeployInput({ appId: " shop ", env: "production", release: "abc123", commit: "f".repeat(100), notes: " hi " });
    expect(d).toMatchObject({ app: "shop", release: "abc123", notes: "hi" });
    expect(typeof d !== "string" && d.commit).toHaveLength(64);
  });

  it("only accepts https links", () => {
    expect(parseDeployInput({ app: "a", env: "b", release: "c", url: "javascript:alert(1)" })).toBe("url must start with https://");
    expect(parseDeployInput({ app: "a", env: "b", release: "c", url: "https://github.com/x/y/commit/1" })).toMatchObject({ url: "https://github.com/x/y/commit/1" });
  });
});

describe("liveAt", () => {
  it("prefers the first real traffic over the pipeline report", () => {
    const seen = new Date("2026-12-01T10:05:00Z");
    const reported = new Date("2026-12-01T10:03:00Z");
    expect(liveAt({ firstSeenAt: seen, reportedAt: reported })).toBe(seen);
    expect(liveAt({ reportedAt: reported })).toBe(reported);
  });
});
