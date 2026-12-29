import { describe, expect, it } from "vitest";
import type { Issue } from "@/lib/diagnosis";
import { parseFilters } from "@/lib/filters";
import { formatAgo } from "@/lib/format";
import { attentionItems, dataFlowChecks, previousPeriod, statusLine, trend } from "@/lib/home";
import { healthBreakdown } from "@/lib/insights";
import type { Overview } from "@/lib/overview";

// The top of the Overview: score breakdown, verdict, ranking, data-flow
// checklist and trends. Pure functions, no database.

const issue = (vital: Issue["vital"], rating: Issue["rating"], figure: string, affected?: number): Issue => ({
  vital,
  rating,
  title: `${vital} title`,
  figure,
  meaning: "",
  affected,
  fixes: [],
});

describe("health score breakdown", () => {
  it("lists what lowered the score, biggest first, and adds up to it", () => {
    const o = {
      vitals: { LCP: { rating: "warn" }, CLS: { rating: "good" }, INP: { rating: "poor" } },
      blockingMs: 12380,
      errorsBySource: { browser: 2, server: 0 },
      failedNetworkCount: 12,
      upstreamFailures: 0,
    } as unknown as Overview;
    const h = healthBreakdown(o);
    expect(h.deductions).toEqual([
      { label: "slow response to clicks", points: 25, rating: "poor" },
      { label: "JavaScript blocking the page", points: 15, rating: "poor" },
      { label: "main content late", points: 12, rating: "warn" },
      { label: "failed browser requests", points: 10, rating: "poor" },
      { label: "browser errors", points: 8, rating: "warn" },
    ]);
    expect(h.score).toBe(30);
  });
});

describe("status line", () => {
  it("leads with the worst problem, then new issues and traffic", () => {
    expect(statusLine([issue("TTFB", "poor", "2.79 s for most visits (good is 800 ms or less)")], 3, 112, 100)).toEqual({
      headline: "Pages load slowly",
      details: ["server takes 2.79 s", "3 new issues", "traffic steady"],
      rating: "poor",
    });
    expect(statusLine([issue("INP", "warn", "340 ms for most visits (good is 200 ms or less)")], 1, 50, 100).details).toEqual([
      "clicks take 340 ms to respond",
      "1 new issue",
      "traffic down 50%",
    ]);
  });

  it("says when all is well, or when there is nothing to judge", () => {
    expect(statusLine([], 0, 90, 0)).toEqual({ headline: "Everything looks healthy", details: [], rating: "good" });
    expect(statusLine([], 2, 90, 60)).toMatchObject({ headline: "New errors need a look", details: ["2 new issues", "traffic up 50%"], rating: "warn" });
    expect(statusLine([], 0, 0, 0).headline).toBe("No data in this time range");
  });
});

describe("needs attention", () => {
  it("ranks poor before needs work, keeps performance first within each, and stops at five", () => {
    const items = attentionItems(
      [issue("TTFB", "poor", "2.79 s for most visits", 1), issue("INP", "warn", "340 ms for most visits", 0.4)],
      [
        { id: "a1", title: "TypeError: cart is undefined", count: 5, route: "/products/elf-bar", reopened: false },
        { id: "a2", title: "Error: boom", count: 1, reopened: true },
      ],
      [
        { name: "GraphQL getCart", calls: 100, failures: 8, p75: 300 },
        { name: "Payments", calls: 10, failures: 1, p75: 200 },
        { name: "Search", calls: 10, failures: 3, p75: 200 },
      ],
    );
    expect(items.map((i) => [i.rating, i.title])).toEqual([
      ["poor", "TTFB title"],
      ["poor", "New issue: TypeError: cart is undefined"],
      ["poor", "Search is failing"],
      ["warn", "INP title"],
      ["warn", "Reopened issue: Error: boom"],
    ]);
    expect(items[0]).toMatchObject({ detail: "2.79 s for most visits · 100% of visits affected", href: "/performance#diagnosis", action: "See fixes" });
    expect(items[1]).toMatchObject({ detail: "/products/elf-bar · 5 times", href: "/issues/a1" });
    expect(items[2]).toMatchObject({ detail: "30% of 10 calls failed", href: "/requests/call?name=Search" });
  });
});

describe("data-flow checks", () => {
  const now = Date.parse("2026-12-24T10:00:00Z");
  const ago = (min: number) => new Date(now - min * 60_000);

  it("points at a missing INGEST_KEY and wrong keys", () => {
    const checks = dataFlowChecks({ "no-key": { count: 3, lastAt: ago(2) }, "wrong-key": { count: 40, lastAt: ago(5) } }, { production: true, ingestKeySet: false }, now);
    expect(checks[0]).toEqual({ state: "fail", text: "`INGEST_KEY` is not set on the monitor, so it refuses all data", detail: "3 batches refused, the last 2 min ago" });
    expect(checks[1]).toMatchObject({ state: "fail", detail: "40 refused, the last 5 min ago" });
    expect(checks[2]).toMatchObject({ state: "ok", text: "Requests are reaching the monitor" });
    expect(checks.at(-1)!.text).toContain("setConsent(true)");
  });

  it("confirms the site route and flags when no site has been heard from", () => {
    const ok = dataFlowChecks({ "accepted-site": { count: 900, lastAt: ago(1) } }, { production: true, ingestKeySet: true }, now);
    expect(ok.slice(0, 3).map((c) => c.state)).toEqual(["ok", "ok", "ok"]);
    expect(ok[2]).toMatchObject({ text: "The site's ingest route is delivering data", detail: "last batch 1 min ago" });
    // Answers older than a day are left out.
    const silent = dataFlowChecks({ "accepted-site": { count: 900, lastAt: ago(60 * 30) } }, { production: true, ingestKeySet: true }, now);
    expect(silent[2]).toMatchObject({ state: "unknown" });
    expect(silent[2].text).toContain("WEB_MONITOR_URL");
  });
});

describe("trends", () => {
  it("compares counts, times and rates with the previous period", () => {
    expect(trend(112, 100, "count", null)).toEqual({ text: "12% more", tone: "neutral", up: true });
    expect(trend(3, 5, "count", true)).toEqual({ text: "40% fewer", tone: "good", up: false });
    expect(trend(3280, 2880, "ms", true)).toEqual({ text: "400 ms slower", tone: "bad", up: true });
    expect(trend(0.012, 0.002, "rate", true)).toEqual({ text: "1.0 points higher", tone: "bad", up: true });
    expect(trend(100, 99, "count", null)).toEqual({ text: "no change", tone: "neutral" });
    expect(trend(5, 0, "count", true)).toEqual({ text: "new this period", tone: "neutral" });
    expect(trend(0, 0, "count", true)).toBeNull();
    expect(trend(null, 10, "ms", true)).toBeNull();
  });

  it("takes the previous period as the same length just before", () => {
    const f = parseFilters({ range: "24h" });
    const p = previousPeriod(f);
    expect(p.to).toEqual(f.from);
    expect(p.to.getTime() - p.from.getTime()).toBe(f.to.getTime() - f.from.getTime());
  });

  it("writes how long ago something happened", () => {
    const now = Date.parse("2026-12-24T10:00:00Z");
    expect(formatAgo(now - 12_000, now)).toBe("12 s ago");
    expect(formatAgo(now - 4 * 60_000, now)).toBe("4 min ago");
    expect(formatAgo(now - 3 * 3600_000, now)).toBe("3 h ago");
    expect(formatAgo(now - 86400_000, now)).toBe("1 day ago");
    expect(formatAgo(now - 3 * 86400_000, now)).toBe("3 days ago");
  });
});
