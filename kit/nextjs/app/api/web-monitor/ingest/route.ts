import { NextResponse, type NextRequest } from "next/server";

// Web Monitor kit for Next.js: forwards browser telemetry to the web monitor.
// Same-origin, so the CSP's 'self' covers it, and the ingest key is added
// here so it never reaches the browser. A no-op when WEB_MONITOR_URL is not
// set. If proxy.ts (middleware) requires login or rewrites /api/*, let
// /api/web-monitor/* through unchanged.

const MAX_BODY_BYTES = 256 * 1024;
const FORWARD_TIMEOUT_MS = 5000;

const noContent = () => new NextResponse(null, { status: 204 });

export async function POST(req: NextRequest) {
  const base = process.env.WEB_MONITOR_URL?.trim();
  if (!base) return noContent();

  if (Number(req.headers.get("content-length")) > MAX_BODY_BYTES) {
    return new NextResponse(null, { status: 413 });
  }
  const body = await req.text();
  if (body.length > MAX_BODY_BYTES) {
    return new NextResponse(null, { status: 413 });
  }

  const key = process.env.WEB_MONITOR_KEY;
  try {
    await fetch(`${base.replace(/\/$/, "")}/ingest`, {
      method: "POST",
      headers: {
        "Content-Type": "text/plain",
        ...(key ? { "X-Web-Monitor-Key": key } : {}),
      },
      body,
      cache: "no-store",
      signal: AbortSignal.timeout(FORWARD_TIMEOUT_MS),
    });
  } catch {
    // Telemetry is best-effort; never surface monitor outages to visitors.
  }
  return noContent();
}
