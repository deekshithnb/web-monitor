import { describe, expect, it } from "vitest";
import { csvFileName, toCsv } from "@/lib/csv";
import { countryCode, countryFlag, countryName, requestCountry } from "@/lib/geo";
import { classifyVisit, sourceName } from "@/lib/traffic";

// Traffic channels, visitor countries and CSV files: pure functions, no database.

describe("classifyVisit", () => {
  const visit = (ref: string, utm: { source?: string; medium?: string } = {}, paid = false) =>
    classifyVisit({ ref, utmSource: utm.source, utmMedium: utm.medium, paid });

  it("sorts referring sites into search, social, email and other sites", () => {
    expect(visit("")).toBe("direct");
    expect(visit("google.co.in")).toBe("search");
    expect(visit("duckduckgo.com")).toBe("search");
    expect(visit("l.facebook.com")).toBe("social");
    expect(visit("t.co")).toBe("social");
    expect(visit("x.com")).toBe("social");
    expect(visit("mail.google.com")).toBe("email");
    expect(visit("outlook.live.com")).toBe("email");
    expect(visit("vapingforum.net")).toBe("referral");
    // A label that only contains a site's name is not that site.
    expect(visit("notgoogle.dev")).toBe("referral");
  });

  it("lets campaign tags and ad clicks decide before the referrer", () => {
    expect(visit("google.com", { source: "google", medium: "cpc" })).toBe("paid");
    expect(visit("instagram.com", { medium: "Paid_Social" })).toBe("paid");
    expect(visit("", { source: "klaviyo", medium: "email" })).toBe("email");
    expect(visit("", { source: "newsletter" })).toBe("email");
    expect(visit("", { source: "facebook" })).toBe("social");
    expect(visit("", { source: "partner", medium: "social" })).toBe("social");
    expect(visit("", {}, true)).toBe("paid");
    expect(visit("", { source: "partner-blog" })).toBe("referral");
  });

  it("names sources by their utm_source or the site without its mobile prefix", () => {
    expect(sourceName("m.facebook.com")).toBe("facebook.com");
    expect(sourceName("lm.facebook.com")).toBe("facebook.com");
    expect(sourceName("google.com", " Google ")).toBe("google");
    expect(sourceName("")).toBe("");
  });
});

describe("visitor country", () => {
  const headers = (h: Record<string, string>) => new Headers(h);

  it("keeps two-letter country codes only", () => {
    expect(countryCode("in")).toBe("IN");
    expect(countryCode(" US ")).toBe("US");
    expect(countryCode("XX")).toBeUndefined();
    expect(countryCode("T1")).toBeUndefined();
    expect(countryCode("USA")).toBeUndefined();
    expect(countryCode(42)).toBeUndefined();
  });

  it("takes the country the site's route forwarded, else the platform's for a direct browser request", () => {
    expect(requestCountry(headers({ "x-web-monitor-country": "DE", "x-vercel-ip-country": "US" }))).toBe("DE");
    expect(requestCountry(headers({ "x-vercel-ip-country": "IN" }))).toBe("IN");
    expect(requestCountry(headers({ "cf-ipcountry": "GB" }))).toBe("GB");
    expect(requestCountry(headers({ "cloudfront-viewer-country": "AU" }))).toBe("AU");
    expect(requestCountry(headers({}))).toBeUndefined();
  });

  it("does not take a server's own country for the visitor's", () => {
    // Sent with the key header: it came through the site's server, which forwarded no country.
    expect(requestCountry(headers({ "x-web-monitor-key": "k", "x-vercel-ip-country": "US" }))).toBeUndefined();
  });

  it("names countries and builds their flags", () => {
    expect(countryName("IN")).toBe("India");
    expect(countryName("US")).toBe("United States");
    expect(countryFlag("IN")).toBe("🇮🇳");
    expect(countryFlag("nope")).toBe("");
  });
});

describe("CSV", () => {
  it("quotes commas, quotes and line breaks", () => {
    expect(toCsv([["Page", "Visits"], ["/a,b", "1,204"], ['say "hi"', "2"], ["two\nlines", "3"]])).toBe(
      'Page,Visits\r\n"/a,b","1,204"\r\n"say ""hi""",2\r\n"two\nlines",3\r\n',
    );
  });

  it("stops cells from running as spreadsheet formulas but keeps negative numbers", () => {
    expect(toCsv([["=HYPERLINK(\"x\")", "+1 cmd", "@SUM(A1)", "-12", "-3.5%"]])).toBe(`"'=HYPERLINK(""x"")",'+1 cmd,'@SUM(A1),-12,-3.5%\r\n`);
  });

  it("names files after the table and the day", () => {
    expect(csvFileName("Browsers · Mobile only", new Date("2026-12-24T10:00:00Z"))).toBe("browsers-mobile-only-2026-12-24.csv");
    expect(csvFileName("···", new Date("2026-12-24T10:00:00Z"))).toBe("table-2026-12-24.csv");
  });
});
