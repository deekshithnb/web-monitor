import type { NextRequest } from "next/server";
import { safeEqual } from "@/lib/secrets";
import {
  deleteSourceMaps,
  listSourceMaps,
  MAX_UPLOAD_BYTES,
  saveSourceMap,
  scriptPath,
  SourceMapError,
} from "@/lib/sourcemaps";

// Source map uploads from build pipelines (kit/scripts/upload-sourcemaps.mjs).
//   PUT    ?app=&release=&path=/_next/static/chunks/a.js   body: the map, gzipped or plain JSON
//   GET    ?app=&release=                                   lists the release's maps
//   DELETE ?app=&release=                                   removes the release's maps
// Authorization: Bearer <SOURCEMAP_KEY>. A separate key from INGEST_KEY,
// which can be visible in page source when a site sends directly.

const json = (status: number, body: unknown) => Response.json(body, { status });

function authorize(req: NextRequest) {
  const key = process.env.SOURCEMAP_KEY ?? "";
  if (!key) return json(503, { error: "Source map uploads are off: set SOURCEMAP_KEY on the monitor" });
  const given = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  return safeEqual(given, key) ? null : json(401, { error: "Wrong or missing source map key" });
}

function params(req: NextRequest, needPath: boolean) {
  const q = req.nextUrl.searchParams;
  const app = q.get("app")?.trim() ?? "";
  const release = q.get("release")?.trim() ?? "";
  if (!app || app.length > 100) return { error: "app is required (up to 100 characters)" };
  if (!release || release.length > 100) return { error: "release is required (up to 100 characters)" };
  if (!needPath) return { app, release };
  const path = scriptPath(q.get("path") ?? "");
  if (!path || !path.startsWith("/") || path.length > 1000 || !/\.[cm]?js$/.test(path)) {
    return { error: "path must be the URL path of a .js file, e.g. /_next/static/chunks/main.js" };
  }
  return { app, release, path };
}

export async function PUT(req: NextRequest) {
  const denied = authorize(req);
  if (denied) return denied;
  const p = params(req, true);
  if ("error" in p) return json(400, p);

  if (Number(req.headers.get("content-length")) > MAX_UPLOAD_BYTES) return json(413, { error: "Map is too large" });
  const body = Buffer.from(await req.arrayBuffer());
  if (body.length > MAX_UPLOAD_BYTES) return json(413, { error: "Map is too large" });
  if (!body.length) return json(400, { error: "Empty body" });

  try {
    const saved = await saveSourceMap(p.app, p.release, p.path!, body);
    return json(201, { path: p.path, ...saved });
  } catch (err) {
    if (err instanceof SourceMapError) return json(400, { error: err.message });
    console.error("Failed to store source map:", err);
    return json(503, { error: "Storage unavailable" });
  }
}

export async function GET(req: NextRequest) {
  const denied = authorize(req);
  if (denied) return denied;
  const p = params(req, false);
  if ("error" in p) return json(400, p);
  try {
    return json(200, { maps: await listSourceMaps(p.app, p.release) });
  } catch (err) {
    console.error("Failed to list source maps:", err);
    return json(503, { error: "Storage unavailable" });
  }
}

export async function DELETE(req: NextRequest) {
  const denied = authorize(req);
  if (denied) return denied;
  const p = params(req, false);
  if ("error" in p) return json(400, p);
  try {
    return json(200, { deleted: await deleteSourceMaps({ app: p.app, release: p.release }) });
  } catch (err) {
    console.error("Failed to delete source maps:", err);
    return json(503, { error: "Storage unavailable" });
  }
}
