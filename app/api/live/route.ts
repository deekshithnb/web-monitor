import { getLiveNow } from "@/lib/live";

// The live visitor count for the home page, which asks every 60 seconds.
// Signed-in dashboard users only (proxy.ts requires the login cookie).

export async function GET(req: Request) {
  const env = new URL(req.url).searchParams.get("env")?.slice(0, 50) || "all";
  try {
    return Response.json(await getLiveNow(env), { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("Failed to count live visitors:", err instanceof Error ? err.message : err);
    return Response.json({ error: "Storage unavailable" }, { status: 503 });
  }
}
