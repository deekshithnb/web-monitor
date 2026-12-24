import { describe, expect, it } from "vitest";
import { formatBucket } from "@/lib/format";
import {
  DEFAULT_TIME_PREFS,
  formatChartTime,
  formatClock,
  formatDateTime,
  parseTimePrefs,
  prefsLabel,
  serializeTimePrefs,
  zoneName,
  zoneOffset,
  type TimePrefs,
} from "@/lib/time";
import { searchZones } from "@/lib/time-zones";

// The dashboard's time zone and clock setting: the cookie format, how times
// are written in each zone and clock, and the time zone search.

const AT = new Date(Date.UTC(2026, 11, 24, 5, 28, 27)); // 05:28:27 UTC = 10:58:27 in India
const india12: TimePrefs = { zone: "Asia/Kolkata", auto: false, clock: "12" };
const utc24: TimePrefs = { zone: "UTC", auto: false, clock: "24" };

describe("time preferences cookie", () => {
  it("round-trips a choice", () => {
    expect(parseTimePrefs(serializeTimePrefs(india12))).toEqual(india12);
    expect(parseTimePrefs(encodeURIComponent("auto|America/New_York|24"))).toEqual({ zone: "America/New_York", auto: true, clock: "24" });
  });

  it("falls back to the defaults for a missing, unknown or tampered value", () => {
    for (const bad of [undefined, "", "auto|Mars/Olympus|12", "fixed|<script>|12", "weird|UTC|12", "%E0%A4%A"]) {
      expect(parseTimePrefs(bad)).toEqual(DEFAULT_TIME_PREFS);
    }
  });
});

describe("formatting times", () => {
  it("writes date and time in the chosen zone and clock", () => {
    expect(formatDateTime(AT, india12)).toBe("2026-12-24 10:58:27 AM IST");
    expect(formatDateTime(AT, utc24)).toBe("2026-12-24 05:28:27 UTC");
    expect(formatDateTime(AT.toISOString(), { zone: "America/New_York", auto: false, clock: "24" })).toBe("2026-12-24 00:28:27 EST");
  });

  it("shows midnight and noon correctly on both clocks", () => {
    const midnight = new Date(Date.UTC(2026, 0, 1, 0, 5));
    const noon = new Date(Date.UTC(2026, 0, 1, 12, 5));
    expect(formatChartTime(midnight, { ...utc24, clock: "12" })).toBe("12:05 AM");
    expect(formatChartTime(midnight, utc24)).toBe("00:05");
    expect(formatChartTime(noon, { ...utc24, clock: "12" })).toBe("12:05 PM");
  });

  it("gives charts short, long and day labels", () => {
    expect(formatChartTime(AT, india12)).toBe("10:58 AM");
    expect(formatChartTime(AT, india12, "long")).toBe("12-24 10:58 AM");
    expect(formatChartTime(AT, india12, "day")).toBe("2026-12-24");
    // A zone ahead of UTC can already be on the next day.
    expect(formatChartTime(new Date(Date.UTC(2026, 11, 24, 20)), { ...india12, zone: "Asia/Tokyo" }, "day")).toBe("2026-12-25");
    expect(formatBucket("24h")(AT, utc24)).toBe("12-24 05:28");
    expect(formatBucket("14d")(AT, utc24)).toBe("2026-12-24");
  });

  it("stamps live updates with the time of day and zone", () => {
    expect(formatClock(AT, india12)).toBe("10:58:27 AM IST");
    expect(prefsLabel(india12, AT)).toBe("IST · 12h");
  });

  it("names zones by abbreviation where one exists, otherwise by offset", () => {
    expect(zoneName("UTC", AT)).toBe("UTC");
    expect(zoneName("America/New_York", AT)).toBe("EST");
    expect(zoneName("America/New_York", new Date(Date.UTC(2026, 6, 1)))).toBe("EDT");
    expect(zoneName("Asia/Dubai", AT)).toBe("GST");
    expect(zoneName("Australia/Sydney", AT)).toBe("GMT+11");
    expect(zoneOffset("Asia/Kolkata", AT)).toBe("UTC+05:30");
    expect(zoneOffset("UTC", AT)).toBe("UTC");
    expect(zoneOffset("Europe/London", AT)).toBe("UTC");
  });
});

describe("time zone search", () => {
  const ids = (q: string) => searchZones(q).map((z) => z.zone);

  it("lists common zones before anything is typed", () => {
    expect(ids("").slice(0, 3)).toEqual(["UTC", "Asia/Kolkata", "America/New_York"]);
  });

  it("finds zones by country, city, abbreviation or zone id", () => {
    expect(ids("india")[0]).toBe("Asia/Kolkata");
    expect(ids("IST")).toContain("Asia/Kolkata");
    expect(ids("new york")[0]).toBe("America/New_York");
    expect(ids("pst")).toContain("America/Los_Angeles");
    expect(ids("ho chi")).toContain("Asia/Ho_Chi_Minh");
    expect(ids("europe/paris")).toEqual(["Europe/Paris"]);
  });

  it("puts names that start with the query first, and caps the list", () => {
    expect(ids("lon")[0]).toBe("Europe/London");
    expect(searchZones("a").length).toBeLessThanOrEqual(50);
    expect(ids("no such place")).toEqual([]);
  });
});

describe("renamed zones", () => {
  it("uses the current name where browsers report an old one", async () => {
    const { currentZoneName } = await import("@/lib/time");
    expect(currentZoneName("Asia/Calcutta")).toBe("Asia/Kolkata");
    expect(currentZoneName("Europe/Paris")).toBe("Europe/Paris");
    expect(searchZones("calcutta")).toEqual([]);
  });
});
