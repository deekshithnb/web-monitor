// Starts the alert check timer on servers that keep running (Docker,
// `npm start`, a VM). Serverless platforms such as Vercel stop the process
// between requests, so there alerts are checked after ingest and by a
// scheduler calling /api/alerts/check (docs/alerts.md).

const DEFAULT_INTERVAL_SECONDS = 60;

export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build" || process.env.VERCEL) return;
  const seconds = Number(process.env.ALERT_CHECK_INTERVAL_SECONDS ?? DEFAULT_INTERVAL_SECONDS);
  if (!Number.isFinite(seconds) || seconds <= 0 || !process.env.MONGODB_URI) return;

  const { runAlertChecks } = await import("./lib/alerts/run");
  // Kept on globalThis so dev reloads do not start a second timer.
  const g = globalThis as typeof globalThis & { __webMonitorAlertTimer?: NodeJS.Timeout };
  if (g.__webMonitorAlertTimer) return;
  g.__webMonitorAlertTimer = setInterval(
    () => void runAlertChecks().catch((err) => console.error("Alert check failed:", err instanceof Error ? err.message : err)),
    Math.max(20, seconds) * 1000,
  );
  g.__webMonitorAlertTimer.unref?.();
}
