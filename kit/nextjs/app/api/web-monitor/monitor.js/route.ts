import { connection } from "next/server";

// Web Monitor kit for Next.js: serves the browser script from this site's
// own domain, so the CSP's 'self' covers it and no next.config.ts rewrite is
// needed. The script is fetched from the monitor and kept in memory for 5
// minutes. (Earlier kit versions used a rewrite to the same path; if both are
// in place, this route is used and the rewrite can be removed.)

const CACHE_MS = 5 * 60_000;
const RETRY_MS = 60_000;
const FETCH_TIMEOUT_MS = 5000;

let cached: { body: string; fetchedAt: number } | null = null;
let nextTry = 0;

const js = (body: string, status: number, maxAge: number) =>
  new Response(body, {
    status,
    headers: { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": `public, max-age=${maxAge}` },
  });

export async function GET() {
  await connection();
  const base = process.env.WEB_MONITOR_URL?.trim().replace(/\/$/, "");
  if (!base) return js("// Web Monitor is off: WEB_MONITOR_URL is not set.\n", 200, 60);

  const now = Date.now();
  if ((!cached || now - cached.fetchedAt > CACHE_MS) && now >= nextTry) {
    try {
      const res = await fetch(`${base}/monitor/v2.js`, { cache: "no-store", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`monitor answered ${res.status}`);
      cached = { body: await res.text(), fetchedAt: now };
    } catch {
      // Keep serving the last copy while the monitor is unreachable, and
      // don't make every page view wait for it: try again in a minute.
      nextTry = now + RETRY_MS;
    }
  }
  return cached ? js(cached.body, 200, 300) : js("// Web Monitor script is unavailable.\n", 503, 0);
}
