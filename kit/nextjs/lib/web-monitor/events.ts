/**
 * Web Monitor kit for Next.js: business events from server code.
 *
 *   track("order_placed", { total: 64.99, items: 3, payment: "card" });
 *   track("payment_failed", { reason: "declined" });
 *
 * Server-side only, so it doesn't depend on browser consent or ad blockers.
 * Events are counted per minute (with sums for numbers and counts per value
 * for short strings), never stored one by one. Without a schema, names and
 * properties are checked against safe patterns, and anything that looks like
 * personal data is dropped. `defineEvents()` restricts events to a list of
 * names, properties and types. track() never throws.
 */

import { noteDropped, recordEvent } from "./metrics";

export type PropType = "number" | "boolean" | "string" | readonly string[];
export type EventSchema = Record<string, Record<string, PropType>>;

const EVENT_NAME = /^[a-z][a-z0-9_]{1,47}$/;
const PROP_NAME = /^[a-z][a-z0-9_]{0,31}$/;
const MAX_PROPS = 10;
const MAX_STRING = 40;
// Property names that hold personal or payment data are dropped whatever
// their value. Names are checked word by word (split on "_"), so "shipping"
// (which contains "ip"), "author" or "product_name" are kept, while
// "ip_address", "customer_email" or "first_name" are not.
const PRIVATE_WORDS = new Set([
  "email", "mail", "phone", "mobile", "tel", "address", "street", "zip", "postcode", "postal",
  "firstname", "lastname", "fullname", "username", "card", "cvv", "cvc", "iban", "account",
  "token", "secret", "password", "passwd", "pwd", "auth", "session", "cookie", "ip", "ssn",
  "dob", "birth", "birthday", "birthdate",
]);
// A "name" that is a person's: on its own, or with one of these words.
const PERSON_WORDS = new Set(["first", "last", "full", "given", "family", "middle", "user", "customer", "contact", "recipient", "billing", "shipping", "display"]);
// Ids of a person: user_id, customer_id, member_id and similar.
const PERSON_ID = /(^|_)(user|customer|member|client|shopper|contact|guest)_?id$/;

/** Whether a property name is for personal or payment data. Exported for tests. */
export function isPrivateName(key: string) {
  const words = key.split("_");
  if (words.some((w) => PRIVATE_WORDS.has(w))) return true;
  if (words.includes("name") && (words.length === 1 || words.some((w) => PERSON_WORDS.has(w)))) return true;
  return PERSON_ID.test(key);
}
// String values that look personal or unique: emails, long numbers, ids, URLs.
const PRIVATE_VALUE = /@|\d{5,}|[0-9a-f]{12,}|https?:|\s{2,}/i;

const store = globalThis as typeof globalThis & { __webMonitorEventSchema?: EventSchema };

/**
 * Only these events, properties and types are kept from now on. A list of
 * strings allows only those values. Call once at startup (for example in
 * instrumentation.ts after register).
 */
export function defineEvents(schema: EventSchema) {
  store.__webMonitorEventSchema = schema;
}

/** The properties to keep for an event, or null to drop the event. Exported for tests. */
export function checkEvent(name: string, props: Record<string, unknown> = {}) {
  if (typeof name !== "string" || !EVENT_NAME.test(name)) return null;
  const schema = store.__webMonitorEventSchema;
  const allowed = schema ? schema[name] : undefined;
  if (schema && !allowed) return null;
  const out: Record<string, number | string | boolean> = {};
  let dropped = 0;
  for (const [key, value] of Object.entries(props ?? {})) {
    if (Object.keys(out).length >= MAX_PROPS || !PROP_NAME.test(key) || isPrivateName(key)) {
      dropped++;
      continue;
    }
    const type = allowed?.[key];
    if (allowed && !type) {
      dropped++;
      continue;
    }
    if (typeof value === "number" && Number.isFinite(value) && (!type || type === "number")) out[key] = value;
    else if (typeof value === "boolean" && (!type || type === "boolean")) out[key] = value;
    else if (typeof value === "string" && value.length <= MAX_STRING && !PRIVATE_VALUE.test(value)) {
      if (Array.isArray(type) ? type.includes(value) : !type || type === "string") out[key] = value.trim().toLowerCase();
      else dropped++;
    } else dropped++;
  }
  if (dropped) noteDropped("schema", dropped);
  return out;
}

/** Counts a business event. Never throws, never blocks: it only updates a counter in memory. */
export function track(name: string, props?: Record<string, unknown>) {
  try {
    const checked = checkEvent(name, props);
    if (checked === null) {
      noteDropped("schema");
      return;
    }
    recordEvent(name, checked);
  } catch {
    // Monitoring must never affect the site.
  }
}
