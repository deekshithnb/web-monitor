import { normalize, readBody, writeBatch } from "@/lib/ingest";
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
    return reply(503, "INGEST_KEY is not set");
  }

  if (Number(req.headers.get("content-length")) > MAX_BODY_BYTES) return reply(413);
  const text = await req.text();
  if (text.length > MAX_BODY_BYTES) return reply(413);

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return reply(400, "Body must be JSON");
  }

  // The key comes from a header (server senders) or the batch body
  // (browsers, since sendBeacon cannot set headers).
  const { key, items, defaults } = readBody(parsed);
  if (ingestKey && !safeEqual(req.headers.get("x-web-monitor-key") ?? key ?? "", ingestKey)) {
    return reply(401);
  }

  try {
    await writeBatch(normalize(items, defaults));
  } catch (err) {
    console.error("Failed to store telemetry:", err instanceof Error ? err.message : err);
    return reply(503);
  }
  return reply(202);
}
