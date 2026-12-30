import { connection, NextResponse } from "next/server";
import { webMonitorStatus } from "../../../../lib/web-monitor/server";

// Web Monitor kit for Next.js: GET /api/web-monitor/status says whether
// monitoring runs on this server and how its last send to the monitor went
// (HTTP status or error), to check a deployment without reading its logs.
// Settings are reported only as set or not set; no URL, key or telemetry.
// On serverless hosts each instance answers for itself.

export async function GET() {
  await connection();
  return NextResponse.json(webMonitorStatus(), { headers: { "Cache-Control": "no-store" } });
}
