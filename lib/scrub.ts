// Removes personal data from telemetry before it is stored. Runs on every
// item, whatever sent it, so clients cannot skip it.

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const CARD_LIKE = /\b(?:\d[ -]?){12,18}\d\b/g;
const AUTH_TOKEN = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;
// Fields that hold URLs: their query strings can carry tokens, emails or order
// ids. Covers OpenTelemetry attribute names too (http.url, url.full, http.target).
const URL_FIELD = /(^|\.)(url|target|filename|referrer|full)$/i;

function passesLuhn(digits: string) {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

export function stripQuery(value: unknown) {
  const s = String(value);
  const i = s.search(/[?#]/);
  return i === -1 ? s : s.slice(0, i);
}

// A URL's query string or fragment inside free text. Stops before a stack
// frame's ":line:col" suffix and before closing quotes or brackets.
const URL_QUERY = /(https?:\/\/[^\s?#)'"]+)[?#][^\s)'"]*?(?=(?::\d+){1,2}(?=[\s)'"]|$)|[\s)'"]|$)/g;

// The same for paths without a host ("GET /search?q=…", "(/_next/app.js?v=2:1:5)"):
// a "/" at the start or after a space or "(" begins the path.
const PATH_QUERY = /(^|[\s(])(\/[^\s?#)'"]*)[?#][^\s)'"]*?(?=(?::\d+){1,2}(?=[\s)'"]|$)|[\s)'"]|$)/g;

/** Removes query strings from URLs and paths inside free text (messages, stacks, span names). */
export const stripUrlQueries = (text: string) => text.replace(URL_QUERY, "$1").replace(PATH_QUERY, "$1$2");

export function scrubText(value: unknown, maxLength = 2000) {
  return stripUrlQueries(String(value))
    .replace(EMAIL, "[email]")
    .replace(CARD_LIKE, (m) => (passesLuhn(m.replace(/\D/g, "")) ? "[card]" : m))
    .replace(AUTH_TOKEN, "$1 [token]")
    .slice(0, maxLength);
}

export function scrubValue(value: unknown, key = "", depth = 0): unknown {
  if (typeof value === "string") {
    return scrubText(URL_FIELD.test(key) ? stripQuery(value) : value);
  }
  if (typeof value === "number" || typeof value === "boolean" || value === null) {
    return value;
  }
  if (typeof value !== "object" || depth > 5) return undefined;
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((v) => scrubValue(v, key, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value).slice(0, 50)) {
    const scrubbed = scrubValue(v, k, depth + 1);
    if (scrubbed !== undefined) out[k] = scrubbed;
  }
  return out;
}
