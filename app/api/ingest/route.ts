import { gunzipSync } from "node:zlib";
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

// Tells package 2.0+ it may gzip large batches; older senders ignore it.
const reply = (status: number, body: string | null = null) =>
  new Response(body, { status, headers: { ...CORS_HEADERS, "X-Web-Monitor-Accept": "gzip" } });

/** The body as text: gzip bodies are unpacked with the same size limit, so a small zip bomb cannot expand. */
async function bodyText(req: Request) {
  if (!/gzip/i.test(req.headers.get("content-encoding") ?? "")) return req.text();
  const raw = Buffer.from(await req.arrayBuffer());
  if (raw.length > MAX_BODY_BYTES) return null;
  // A platform may already have unpacked it.
  if (raw[0] !== 0x1f || raw[1] !== 0x8b) return raw.toString("utf8");
  return gunzipSync(raw, { maxOutputLength: MAX_BODY_BYTES }).toString("utf8");
}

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
  let text: string | null;
  try {
    text = await bodyText(req);
  } catch {
    // Corrupt gzip, or unpacked past the limit.
    return tooLarge();
  }
  if (text === null || text.length > MAX_BODY_BYTES) return tooLarge();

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
    const written = await writeBatch(batch);
    if (written.duplicate) {
      noteIngest("duplicate-batch");
      return reply(202);
    }
    // A retry that arrived while the first copy is still being written: the sender tries again shortly.
    if (written.busy) return reply(503, "Batch is being written");
    noteIngest("limited-names", undefined, written.limited);
    noteIngest("invalid-items", undefined, batch.skipped.invalid);
    noteIngest("feature-off", undefined, batch.skipped.featureOff);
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
