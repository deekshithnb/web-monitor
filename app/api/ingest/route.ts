import { after } from "next/server";
import { maybeRunAlertChecks } from "@/lib/alerts/run";
import { requestCountry } from "@/lib/geo";
import { normalize, readBody, writeBatch } from "@/lib/ingest";
import { noteIngest } from "@/lib/ingest-status";
import { safeEqual } from "@/lib/secrets";

const MAX_BODY_BYTES = 1024 * 1024;

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-Web-Monitor-Key",
};

const reply = (status: number, body: string | null = null) =>
  new Response(body, { status, headers: CORS_HEADERS });

export function OPTIONS() {
  return reply(204);
}

export async function POST(req: Request) {
  // Without a key anyone could write to the database, so production refuses
  // to run open. Local development may leave it empty.
  const ingestKey = process.env.INGEST_KEY ?? "";
  if (!ingestKey && process.env.NODE_ENV === "production") {
    console.error("Ingest refused: INGEST_KEY is not set");
    noteIngest("no-key");
    return reply(503, "INGEST_KEY is not set");
  }

  if (Number(req.headers.get("content-length")) > MAX_BODY_BYTES) return tooLarge();
  const text = await req.text();
  if (text.length > MAX_BODY_BYTES) return tooLarge();

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    noteIngest("bad-json");
    return reply(400, "Body must be JSON");
  }

  // The key comes from a header (server senders) or the batch body
  // (browsers, since sendBeacon cannot set headers).
  const { key, items, defaults } = readBody(parsed);
  if (ingestKey && !safeEqual(req.headers.get("x-web-monitor-key") ?? key ?? "", ingestKey)) {
    noteIngest("wrong-key");
    return reply(401);
  }

  // The visitor's country comes from request headers only, never the body.
  const batch = normalize(items, { ...defaults, country: requestCountry(req.headers) });
  try {
    await writeBatch(batch);
  } catch (err) {
    console.error("Failed to store telemetry:", err instanceof Error ? err.message : err);
    return reply(503);
  }
  // A new error may be a new issue or part of a spike: check alerts once the
  // response is sent, so new-issue alerts go out within seconds even without
  // a scheduler. Throttled to one check per 5 seconds.
  if (batch.errors.length) {
    const origin = new URL(req.url).origin;
    after(() => maybeRunAlertChecks(origin).catch((err) => console.error("Alert check failed:", err)));
  }
  // A key in the header means a server sent it: normally a site's ingest route.
  noteIngest(req.headers.has("x-web-monitor-key") ? "accepted-site" : "accepted-direct");
  return reply(202);
}

function tooLarge() {
  noteIngest("too-large");
  return reply(413);
}
