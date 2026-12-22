import { describe, expect, it } from "vitest";
import { liveAt, parseDeployInput } from "@/lib/deploys";
import { compareReleases, percent, type ReleaseStats } from "@/lib/releases";

const stats = (over: Partial<ReleaseStats> = {}): ReleaseStats => ({
  sessions: 0,
  pageViews: 0,
  errors: 0,
  errorSessions: 0,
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
    expect(compareReleases(stats({ sessions: 10, errorSessions: 5 }), stats({ sessions: 100, errorSessions: 1 })).verdict).toBe("early");
  });

  it("marks a release worse when its error rate doubles and passes the minimum", () => {
    const c = compareReleases(stats({ sessions: 80, errorSessions: 16 }), stats({ sessions: 80, errorSessions: 2 }));
    expect(c.verdict).toBe("worse");
    expect(c.basis).toBe("sessions");
    expect(c.rate).toBeCloseTo(0.2);
    expect(c.previousRate).toBeCloseTo(0.025);
    expect(c.reasons[0]).toContain("8.0×");
  });

  it("does not alert on tiny rates even when they double", () => {
    // 0.2% → 0.4%: doubled, but below the 1% minimum.
    const c = compareReleases(stats({ sessions: 1000, errorSessions: 4 }), stats({ sessions: 1000, errorSessions: 2 }));
    expect(c.verdict).not.toBe("worse");
  });

  it("marks a release worse for many new issues alone", () => {
    const c = compareReleases(stats({ sessions: 80, errorSessions: 1, newIssues: 6 }), stats({ sessions: 80, errorSessions: 1 }));
    expect(c.verdict).toBe("worse");
    expect(c.reasons.join(" ")).toContain("6 new issues");
  });

  it("marks a release better when errors drop by a third or more", () => {
    expect(compareReleases(stats({ sessions: 100, errorSessions: 2 }), stats({ sessions: 100, errorSessions: 10 })).verdict).toBe("better");
  });

  it("uses server requests for apps without browser sessions", () => {
    const c = compareReleases(stats({ requests: 200, serverErrors: 40 }), stats({ requests: 200, serverErrors: 4 }));
    expect(c.basis).toBe("requests");
    expect(c.verdict).toBe("worse");
  });

  it("does not compare a session rate with a request rate", () => {
    const c = compareReleases(stats({ sessions: 100, errorSessions: 30 }), stats({ requests: 100, serverErrors: 1 }));
    expect(c.previousRate).toBeNull();
    expect(c.verdict).toBe("same");
  });

  it("follows custom thresholds", () => {
    const cur = stats({ sessions: 80, errorSessions: 6 });
    const prev = stats({ sessions: 80, errorSessions: 4 });
    expect(compareReleases(cur, prev).verdict).not.toBe("worse");
    expect(compareReleases(cur, prev, { factor: 1, minRatePercent: 1 }).verdict).toBe("worse");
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
