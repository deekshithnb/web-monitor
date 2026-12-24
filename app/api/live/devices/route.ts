import { getLiveDevices } from "@/lib/live";

// Live performance per device for the Devices page, which asks every 30
// seconds. Signed-in dashboard users only (proxy.ts requires the login cookie).

export async function GET(req: Request) {
  const env = new URL(req.url).searchParams.get("env")?.slice(0, 50) || "all";
  try {
    return Response.json(await getLiveDevices(env), { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("Failed to load live devices:", err instanceof Error ? err.message : err);
    return Response.json({ error: "Storage unavailable" }, { status: 503 });
  }
}
