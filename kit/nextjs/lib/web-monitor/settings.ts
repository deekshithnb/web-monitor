// Web Monitor kit for Next.js: settings, read on the server. The plain
// WEB_MONITOR_* names are the ones to set; the NEXT_PUBLIC_WEB_MONITOR_*
// names of earlier kit versions still work. On Vercel and AWS Amplify the
// release defaults to the deployed commit (first 12 characters), the same
// value scripts/mark-deploy.mjs and scripts/upload-sourcemaps.mjs use.

const commit = (value: string | undefined) => (value && /^[0-9a-f]{7,40}$/i.test(value) ? value.slice(0, 12) : undefined);

export function webMonitorSettings() {
  return {
    url: process.env.WEB_MONITOR_URL?.trim().replace(/\/$/, "") || undefined,
    key: process.env.WEB_MONITOR_KEY || undefined,
    appId: process.env.WEB_MONITOR_APP_ID || process.env.NEXT_PUBLIC_WEB_MONITOR_APP_ID || undefined,
    env: process.env.WEB_MONITOR_ENV || process.env.NEXT_PUBLIC_WEB_MONITOR_ENV || process.env.NODE_ENV,
    release:
      process.env.WEB_MONITOR_RELEASE ||
      process.env.NEXT_PUBLIC_WEB_MONITOR_RELEASE ||
      commit(process.env.VERCEL_GIT_COMMIT_SHA) ||
      commit(process.env.AWS_COMMIT_ID) ||
      undefined,
  };
}
