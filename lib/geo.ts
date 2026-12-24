// The visitor's country, from the header the hosting platform adds to each
// request (Vercel, Cloudflare, CloudFront, Netlify). Only the two-letter code
// is kept; IP addresses are never read or stored.

/** Set by the site's ingest route (the kit), which sees the visitor's own request. */
export const FORWARDED_COUNTRY_HEADER = "x-web-monitor-country";

const PLATFORM_HEADERS = ["x-vercel-ip-country", "cf-ipcountry", "cloudfront-viewer-country", "x-country"];

const CODE = /^[A-Z]{2}$/;
// Placeholders platforms send for unknown, Tor or anonymous visitors.
const NOT_A_COUNTRY = new Set(["XX", "ZZ", "T1", "A1", "A2", "O1", "EU", "AP"]);

export function countryCode(value: unknown) {
  if (typeof value !== "string") return undefined;
  const code = value.trim().toUpperCase();
  return CODE.test(code) && !NOT_A_COUNTRY.has(code) ? code : undefined;
}

/** The country of the visitor who sent this ingest request, where it can be told. */
export function requestCountry(headers: Headers) {
  const forwarded = countryCode(headers.get(FORWARDED_COUNTRY_HEADER));
  if (forwarded) return forwarded;
  // A batch sent with the key header came through a server (the site's
  // ingest route or a server sender), so this request's own country is the
  // server's, not the visitor's.
  if (headers.has("x-web-monitor-key")) return undefined;
  for (const name of PLATFORM_HEADERS) {
    const code = countryCode(headers.get(name));
    if (code) return code;
  }
  return undefined;
}

let names: Intl.DisplayNames | null = null;

/** "India" for "IN"; the code itself where the runtime has no name for it. */
export function countryName(code: string) {
  try {
    names ??= new Intl.DisplayNames(["en"], { type: "region" });
    return names.of(code) ?? code;
  } catch {
    return code;
  }
}

/** The flag emoji for a two-letter code, built from regional indicator letters. */
export const countryFlag = (code: string) =>
  CODE.test(code) ? String.fromCodePoint(...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65)) : "";
