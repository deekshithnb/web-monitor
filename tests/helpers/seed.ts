import { normalize, writeBatch } from "@/lib/ingest";

// Sends items through the real ingest path (normalize + writeBatch), the
// same code the /ingest route runs, so issues, releases and live visitors
// are updated exactly as in production.
export async function ingest(items: Record<string, unknown>[]) {
  const batch = normalize(items, {});
  await writeBatch(batch);
  return batch;
}

type Opts = { app?: string; env?: string; release?: string; url?: string; ts?: number; sessionId?: string };

const base = ({ app = "shop", env = "production", release = "1.0.0", url = "/", ts = Date.now(), sessionId }: Opts) => ({
  appId: app,
  env,
  release,
  host: "shop.test",
  url,
  ts,
  ...(sessionId ? { sessionId } : {}),
});

export const pageview = (o: Opts = {}) => ({ ...base(o), type: "pageview", data: { browser: "Chrome 131", os: "Windows" } });

export const browserError = (message: string, o: Opts & { name?: string } = {}) => ({
  ...base(o),
  type: "error",
  data: { name: o.name ?? "Error", message, stack: `${o.name ?? "Error"}: ${message}\n    at f (https://shop.test/app.js:1:1)` },
});

export const serverError = (message: string, o: Opts & { name?: string } = {}) => ({
  ...base(o),
  type: "server-error",
  data: { name: o.name ?? "Error", message, kind: "request" },
});

export const vital = (name: string, value: number, o: Opts = {}) => ({ ...base(o), type: "vital", data: { name, value } });

export const upstreamCall = (name: string, ok: boolean, o: Opts = {}) => ({
  ...base(o),
  type: "server-span",
  data: { name, durationMs: 300, ok, status: ok ? 200 : 502 },
});

export const serverLog = (level: string, message: string, o: Opts = {}) => ({ ...base(o), type: "server-log", data: { level, message } });

/** A 32-character id, as the browser script makes. */
export const sid = (n: number) => n.toString(16).padStart(32, "0");
