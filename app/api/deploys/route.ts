import { parseDeployInput, saveReportedDeploy } from "@/lib/deploys";
import { safeEqual } from "@/lib/secrets";

// Deploy reports from build pipelines (scripts/mark-deploy.mjs, or curl).
// Authenticated with the ingest key every connected site already has, in
// X-Web-Monitor-Key or "Authorization: Bearer <key>". Deploys are also
// detected without this endpoint, when data from a new release first
// arrives; a report adds the commit, branch, author and a link.

const MAX_BODY_BYTES = 16 * 1024;

const json = (status: number, body: unknown) => Response.json(body, { status });

export async function POST(req: Request) {
  const key = process.env.INGEST_KEY ?? "";
  if (!key && process.env.NODE_ENV === "production") return json(503, { error: "INGEST_KEY is not set" });
  const given = req.headers.get("x-web-monitor-key") ?? req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (key && !safeEqual(given, key)) return json(401, { error: "Wrong or missing key" });

  const text = await req.text();
  if (text.length > MAX_BODY_BYTES) return json(413, { error: "Body too large" });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return json(400, { error: "Body must be JSON" });
  }
  const input = parseDeployInput(body);
  if (typeof input === "string") return json(400, { error: input });
  try {
    await saveReportedDeploy(input);
  } catch (err) {
    console.error("Failed to store deploy:", err instanceof Error ? err.message : err);
    return json(503, { error: "Storage unavailable" });
  }
  return json(202, { ok: true, app: input.app, env: input.env, release: input.release });
}
