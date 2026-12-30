import type { NextRequest } from "next/server";
import { GET as getScript } from "../../../kit/nextjs/app/api/web-monitor/monitor.js/route";
import { POST as forward } from "../../../kit/nextjs/app/api/web-monitor/ingest/route";
import { GET as getStatus } from "../../../kit/nextjs/app/api/web-monitor/status/route";

// Both of the kit's routes behind one catch-all, so a site needs a single
// file, app/api/web-monitor/[...path]/route.ts:
//   export { GET, POST } from "@deekshithnb/web-monitor/route";
// GET /api/web-monitor/monitor.js serves the browser script and
// POST /api/web-monitor/ingest forwards browser batches with the ingest key.
// GET /api/web-monitor/status says whether monitoring runs and how its last send went.

const notFound = () => new Response(null, { status: 404 });
const last = (req: Request) => new URL(req.url).pathname.replace(/\/$/, "").split("/").pop();

export function GET(req: NextRequest) {
  const path = last(req);
  return path === "monitor.js" ? getScript() : path === "status" ? getStatus() : notFound();
}

export function POST(req: NextRequest) {
  return last(req) === "ingest" ? forward(req) : notFound();
}
