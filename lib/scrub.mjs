// Removes personal data from telemetry before it is stored. Runs on every
// event, whatever sent it, so clients cannot skip it.

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const CARD_LIKE = /\b(?:\d[ -]?){12,18}\d\b/g;
const AUTH_TOKEN = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;
// Fields that hold URLs: their query strings can carry tokens, emails or order ids.
const URL_FIELDS = new Set(["url", "target", "filename", "referrer"]);

function passesLuhn(digits) {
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

export function stripQuery(value) {
  const s = String(value);
  const i = s.search(/[?#]/);
  return i === -1 ? s : s.slice(0, i);
}

export function scrubText(value, maxLength = 2000) {
  return String(value)
    .replace(EMAIL, "[email]")
    .replace(CARD_LIKE, (m) =>
      passesLuhn(m.replace(/\D/g, "")) ? "[card]" : m,
    )
    .replace(AUTH_TOKEN, "$1 [token]")
    .slice(0, maxLength);
}

export function scrubValue(value, key = "", depth = 0) {
  if (typeof value === "string") {
    return scrubText(URL_FIELDS.has(key) ? stripQuery(value) : value);
  }
  if (typeof value === "number" || typeof value === "boolean" || value === null) {
    return value;
  }
  if (typeof value !== "object" || depth > 5) return undefined;
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((v) => scrubValue(v, key, depth + 1));
  }
  const out = {};
  for (const [k, v] of Object.entries(value).slice(0, 50)) {
    const scrubbed = scrubValue(v, k, depth + 1);
    if (scrubbed !== undefined) out[k] = scrubbed;
  }
  return out;
}
