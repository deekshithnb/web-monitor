import { runAlertChecks } from "@/lib/alerts/run";
import { safeEqual } from "@/lib/secrets";

// Runs the alert checks. For schedulers: Vercel Cron (which sends
// "Authorization: Bearer <CRON_SECRET>" by itself), GitHub Actions, AWS
// EventBridge or any cron service calling it every minute or two.

export const dynamic = "force-dynamic";

async function handle(req: Request) {
  const secret = process.env.CRON_SECRET ?? "";
  if (!secret) return Response.json({ error: "Set CRON_SECRET on the monitor to use this endpoint" }, { status: 503 });
  const given = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!safeEqual(given, secret)) return Response.json({ error: "Wrong or missing CRON_SECRET" }, { status: 401 });
  try {
    return Response.json(await runAlertChecks({ origin: new URL(req.url).origin }));
  } catch (err) {
    console.error("Alert check failed:", err);
    return Response.json({ error: "Storage unavailable" }, { status: 503 });
  }
}

export const GET = handle;
export const POST = handle;
