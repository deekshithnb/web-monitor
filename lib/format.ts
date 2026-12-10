/**
 * "Name: message", unless the message already starts with the name, as
 * browser messages do ("Uncaught TypeError: …").
 */
export function errorTitle(name: string | undefined, message: string) {
  if (!name || message.replace(/^Uncaught /, "").startsWith(`${name}:`)) return message;
  return `${name}: ${message}`;
}

export const formatTime = (d: Date) => d.toISOString().replace("T", " ").slice(0, 19) + " UTC";

export const formatCount = (n: number) => n.toLocaleString("en-US");

export function formatMs(ms: number | null) {
  if (ms === null) return "—";
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${Math.round(ms)} ms`;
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
