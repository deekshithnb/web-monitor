// Settings each deployment can change through environment variables. One
// copy of web-monitor serves one project (docs/toolkit/README.md).

/** Name shown in the dashboard header, browser tab and sign-in page. */
export const monitorName = () => process.env.MONITOR_NAME?.trim() || "Web Monitor";

/**
 * The database plan's storage limit in bytes, from STORAGE_LIMIT_MB, so the
 * Overview can show how full storage is. Null when not set.
 */
export function storageLimitBytes() {
  const mb = Number(process.env.STORAGE_LIMIT_MB);
  return Number.isFinite(mb) && mb > 0 ? mb * 1024 ** 2 : null;
}
