import { afterEach, describe, expect, it, vi } from "vitest";
import { authMode, createSessionToken, safeNextPath, verifySessionToken } from "@/lib/auth";
import { fillBuckets, filterParams, matchFilters, parseFilters } from "@/lib/filters";
import { errorTitle, formatBytes, formatMs, formatOffset, formatVital } from "@/lib/format";
import { rate } from "@/lib/overview";
import { safeEqual } from "@/lib/secrets";
import { parseStack, scriptPath } from "@/lib/sourcemaps";
import { timeline } from "@/lib/timeline";
import { isTraceId } from "@/lib/traces";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("dashboard sign-in tokens", () => {
  it("round-trips the role and name", async () => {
    vi.stubEnv("DASHBOARD_PASSWORD", "admin-pass");
    const token = await createSessionToken({ role: "viewer", name: "Priya" });
    expect(await verifySessionToken(token)).toEqual({ role: "viewer", name: "Priya" });
  });

  it("rejects tampered, foreign and expired tokens", async () => {
    vi.stubEnv("DASHBOARD_PASSWORD", "admin-pass");
    const token = await createSessionToken({ role: "viewer", name: "Priya" });
    const [payload, sig] = token.split(".");
    // Changing the role in the payload breaks the signature.
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, "base64url").toString()), r: "admin" })).toString("base64url");
    expect(await verifySessionToken(`${forged}.${sig}`)).toBeNull();
    expect(await verifySessionToken("garbage")).toBeNull();
    expect(await verifySessionToken(undefined)).toBeNull();

    // A new password signs everyone out.
    vi.stubEnv("DASHBOARD_PASSWORD", "changed");
    expect(await verifySessionToken(token)).toBeNull();

    vi.stubEnv("DASHBOARD_PASSWORD", "admin-pass");
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 8 * 86_400_000);
    expect(await verifySessionToken(token)).toBeNull();
  });

  it("runs open without a password only outside production", () => {
    vi.stubEnv("DASHBOARD_PASSWORD", "");
    vi.stubEnv("NODE_ENV", "development");
    expect(authMode()).toBe("open");
    vi.stubEnv("NODE_ENV", "production");
    expect(authMode()).toBe("misconfigured");
    vi.stubEnv("DASHBOARD_PASSWORD", "x");
    expect(authMode()).toBe("password");
  });

  it("only redirects to same-site paths after sign-in", () => {
    expect(safeNextPath("/issues?x=1")).toBe("/issues?x=1");
    expect(safeNextPath("//evil.test")).toBe("/");
    expect(safeNextPath("https://evil.test")).toBe("/");
    expect(safeNextPath(undefined)).toBe("/");
  });

  it("compares secrets of any length", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });
});

describe("filters", () => {
  it("defaults to the last 24 hours and all environments", () => {
    const f = parseFilters({});
    expect(f).toMatchObject({ range: "24h", env: "all", release: "all" });
    expect(f.to.getTime() - f.from.getTime()).toBe(86_400_000);
  });

  it("ignores unknown ranges and keeps others in links", () => {
    expect(parseFilters({ range: "1y" }).range).toBe("24h");
    const f = parseFilters({ range: "7d", env: "production", release: "1.2" });
    expect(filterParams(f).toString()).toBe("range=7d&env=production&release=1.2");
    expect(matchFilters(f)).toMatchObject({ env: "production", release: "1.2" });
  });

  it("fills empty chart buckets with zero", () => {
    const f = parseFilters({ range: "1h" });
    const buckets = fillBuckets(f, []);
    expect(buckets.length).toBeGreaterThanOrEqual(12);
    expect(buckets.every((b) => b.count === 0)).toBe(true);
  });
});

describe("timeline buckets", () => {
  it("has one bucket per minute for the last hour and places rows in them", () => {
    const f = parseFilters({ range: "1h" });
    const t = timeline(f);
    expect(t.step).toBe(60_000);
    expect(t.times.length).toBeGreaterThanOrEqual(60);
    const s = t.series("Errors", [{ t: t.times[3], v: 7 }, { t: 123, v: 9 }]);
    expect(s.values[3]).toBe(7);
    expect(s.values.reduce<number>((a, v) => a + (v ?? 0), 0)).toBe(7);
  });
});

describe("formatting", () => {
  it("formats durations, sizes and vitals", () => {
    expect(formatMs(450)).toBe("450 ms");
    expect(formatMs(2500)).toBe("2.50 s");
    expect(formatMs(null)).toBe("—");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatVital("CLS", 0.1234)).toBe("0.123");
    expect(formatOffset(-65_000)).toBe("−1:05");
  });

  it("does not repeat the error name", () => {
    expect(errorTitle("TypeError", "x is undefined")).toBe("TypeError: x is undefined");
    expect(errorTitle("TypeError", "Uncaught TypeError: x")).toBe("Uncaught TypeError: x");
  });

  it("rates vitals against Google's limits", () => {
    expect(rate("LCP", 2000)).toBe("good");
    expect(rate("LCP", 3000)).toBe("warn");
    expect(rate("LCP", 5000)).toBe("poor");
    expect(rate("CLS", null)).toBe("no-data");
  });
});

describe("stack parsing", () => {
  it("reads Chrome and Firefox/Safari frames", () => {
    const frames = parseStack("TypeError: x\n    at total (https://shop.test/app.js:10:5)\ntotal@https://shop.test/app.js:12:7");
    expect(frames[0]).toEqual({ raw: "TypeError: x" });
    expect(frames[1]).toMatchObject({ fn: "total", url: "https://shop.test/app.js", line: 10, column: 5 });
    expect(frames[2]).toMatchObject({ fn: "total", line: 12, column: 7 });
  });

  it("matches scripts by path, whatever the domain", () => {
    expect(scriptPath("https://cdn.shop.test/_next/static/chunks/a.js?v=1")).toBe("/_next/static/chunks/a.js");
  });

  it("recognises trace ids", () => {
    expect(isTraceId("0123456789abcdef0123456789abcdef")).toBe(true);
    expect(isTraceId("xyz")).toBe(false);
  });
});
