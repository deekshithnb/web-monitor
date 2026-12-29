import type { RangeKey } from "./filters";
import { formatChartTime, type TimePrefs } from "./time";

/**
 * "Name: message", unless the message already starts with the name, as
 * browser messages do ("Uncaught TypeError: …").
 */
export function errorTitle(name: string | undefined, message: string) {
  if (!name || message.replace(/^Uncaught /, "").startsWith(`${name}:`)) return message;
  return `${name}: ${message}`;
}

/** Always UTC: for alert messages, which have no viewer. The dashboard shows times with <Time>. */
export const formatTime = (d: Date) => d.toISOString().replace("T", " ").slice(0, 19) + " UTC";

/** Chart bucket label in the viewer's time zone: the day for 14 days, otherwise month-day and time. */
export const formatBucket = (range: RangeKey) => (d: Date, prefs: TimePrefs) => formatChartTime(d, prefs, range === "14d" ? "day" : "long");

export const formatCount = (n: number) => n.toLocaleString("en-US");

export const formatPercent = (share: number) => `${(share * 100).toFixed(share && share < 0.01 ? 1 : 0)}%`;

export function formatMs(ms: number | null) {
  if (ms === null) return "—";
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${Math.round(ms)} ms`;
}

/** Time from a reference point, as m:ss or h:mm:ss; earlier times get a minus sign. */
export function formatOffset(ms: number) {
  const s = Math.round(Math.abs(ms) / 1000);
  const sign = ms <= -500 ? "−" : "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return sign + (s >= 3600 ? `${Math.floor(s / 3600)}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}` : `${Math.floor(s / 60)}:${pad(s % 60)}`);
}

export function formatBytes(bytes: number) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

/** CLS has no unit; the other vitals are milliseconds. */
export const formatVital = (name: string, value: number | null) =>
  value === null ? "—" : name === "CLS" ? value.toFixed(3) : formatMs(value);

/** "12 s ago", "4 min ago", "3 h ago", "2 days ago": how long before `now`. */
export function formatAgo(at: Date | number, now: Date | number = Date.now()) {
  const s = Math.max(0, Math.round((Number(now) - Number(at)) / 1000));
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  const days = Math.floor(s / 86400);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}
