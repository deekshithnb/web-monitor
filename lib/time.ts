// How the dashboard shows times: a time zone and a 12- or 24-hour clock,
// chosen per browser and kept in a cookie so server-rendered pages use them
// from the first paint. Shared by server pages and client components.
// Chart buckets and stored data stay in UTC; only the labels change.

export const TIME_COOKIE = "web-monitor-time";

export type Clock = "12" | "24";

/**
 * `auto`: follow the browser's time zone (`zone` is the one it reported last).
 * Otherwise `zone` was picked by the viewer.
 */
export type TimePrefs = { zone: string; auto: boolean; clock: Clock };

export const DEFAULT_TIME_PREFS: TimePrefs = { zone: "UTC", auto: true, clock: "24" };

export function isTimeZone(zone: unknown): zone is string {
  if (typeof zone !== "string" || !zone || zone.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** Cookie value "auto|Asia/Kolkata|12" or "fixed|UTC|24"; anything else gives the defaults. */
export function parseTimePrefs(value: string | undefined | null): TimePrefs {
  const [mode, zone, clock] = (value ? safeDecode(value) : "").split("|");
  if ((mode !== "auto" && mode !== "fixed") || !isTimeZone(zone)) return DEFAULT_TIME_PREFS;
  return { zone, auto: mode === "auto", clock: clock === "12" ? "12" : "24" };
}

export const serializeTimePrefs = (p: TimePrefs) => `${p.auto ? "auto" : "fixed"}|${p.zone}|${p.clock}`;

function safeDecode(v: string) {
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
}

// Browsers report some zones under names the cities have since dropped.
const RENAMED: Record<string, string> = {
  "Asia/Calcutta": "Asia/Kolkata",
  "Asia/Saigon": "Asia/Ho_Chi_Minh",
  "Asia/Katmandu": "Asia/Kathmandu",
  "Asia/Rangoon": "Asia/Yangon",
  "Europe/Kiev": "Europe/Kyiv",
  "Atlantic/Faeroe": "Atlantic/Faroe",
};

/** The current name of a zone ("Asia/Kolkata" for "Asia/Calcutta"), where this runtime knows it. */
export function currentZoneName(zone: string) {
  const renamed = RENAMED[zone];
  return renamed && isTimeZone(renamed) ? renamed : zone;
}

/** The browser's own time zone and whether its locale uses a 12-hour clock. */
export function browserTimePrefs(): TimePrefs {
  const options = new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions();
  const zone = isTimeZone(options.timeZone) ? currentZoneName(options.timeZone) : "UTC";
  return { zone, auto: true, clock: options.hour12 ? "12" : "24" };
}

// Building a formatter is slow; each zone and style is built once.
const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(locale: string, options: Intl.DateTimeFormatOptions) {
  const key = `${locale}|${JSON.stringify(options)}`;
  let f = formatters.get(key);
  if (!f) formatters.set(key, (f = new Intl.DateTimeFormat(locale, options)));
  return f;
}

type Parts = Record<"year" | "month" | "day" | "hour" | "minute" | "second" | "dayPeriod", string>;

function parts(d: Date, p: TimePrefs): Parts {
  const out = { year: "", month: "", day: "", hour: "", minute: "", second: "", dayPeriod: "" };
  const f = formatter("en-US", {
    timeZone: p.zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: p.clock === "12" ? "numeric" : "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: p.clock === "12" ? "h12" : "h23",
  });
  for (const part of f.formatToParts(d)) if (part.type in out) out[part.type as keyof Parts] = part.value;
  return out;
}

const toDate = (v: Date | number | string) => (v instanceof Date ? v : new Date(v));

/**
 * A short name for the zone at that moment: "UTC", "EST", "IST", "GST", or
 * an offset such as "GMT+11" where no common abbreviation exists.
 */
export function zoneName(zone: string, at: Date = new Date()) {
  let fallback = "";
  for (const locale of ["en-US", "en-IN", "en-GB"]) {
    const name = formatter(locale, { timeZone: zone, timeZoneName: "short" })
      .formatToParts(at)
      .find((x) => x.type === "timeZoneName")?.value;
    if (!name) continue;
    if (!/^GMT[+-]/.test(name)) return name;
    fallback ||= name;
  }
  return fallback || zone;
}

/** The zone's offset from UTC at that moment, e.g. "UTC+05:30" or "UTC". */
export function zoneOffset(zone: string, at: Date = new Date()) {
  const name = formatter("en-US", { timeZone: zone, timeZoneName: "longOffset" })
    .formatToParts(at)
    .find((x) => x.type === "timeZoneName")?.value;
  return !name || /^GMT([+-]00:?00)?$/.test(name) ? "UTC" : name.replace("GMT", "UTC");
}

const clockText = (x: Parts, p: TimePrefs, seconds: boolean) =>
  `${x.hour}:${x.minute}${seconds ? `:${x.second}` : ""}${p.clock === "12" ? ` ${x.dayPeriod}` : ""}`;

/** "2026-12-24 10:58:27 AM IST" or "2026-12-24 10:58:27 IST". */
export function formatDateTime(value: Date | number | string, p: TimePrefs) {
  const d = toDate(value);
  const x = parts(d, p);
  return `${x.year}-${x.month}-${x.day} ${clockText(x, p, true)} ${zoneName(p.zone, d)}`;
}

/** "10:58:27 AM IST": the time of day with seconds and zone, for "updated" stamps. */
export function formatClock(value: Date | number | string, p: TimePrefs) {
  const d = toDate(value);
  return `${clockText(parts(d, p), p, true)} ${zoneName(p.zone, d)}`;
}

/** Chart labels: "10:55 AM", or "12-24 10:55 AM" with `long`; "2026-12-24" for whole days. */
export function formatChartTime(value: Date | number | string, p: TimePrefs, style: "short" | "long" | "day" = "short") {
  const x = parts(toDate(value), p);
  if (style === "day") return `${x.year}-${x.month}-${x.day}`;
  const time = clockText(x, p, false);
  return style === "long" ? `${x.month}-${x.day} ${time}` : time;
}

/** What the header button shows, e.g. "IST · 12h". */
export const prefsLabel = (p: TimePrefs, at: Date = new Date()) => `${zoneName(p.zone, at)} · ${p.clock}h`;
