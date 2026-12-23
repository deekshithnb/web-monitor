// Web Monitor kit for Next.js: settings, read on the server. The plain
// WEB_MONITOR_* names are the ones to set; the NEXT_PUBLIC_WEB_MONITOR_*
// names of earlier kit versions still work. On Vercel the release defaults
// to the deployed commit (first 12 characters), the same value
// scripts/mark-deploy.mjs and scripts/upload-sourcemaps.mjs use. The
// app ID defaults to the project's package.json name (without its @scope/),
// so a site needs only WEB_MONITOR_URL and WEB_MONITOR_KEY. Elsewhere in
// production the release is the Next.js build ID, the same during the build
// (static pages) and while serving, so each deploy is its own release. It
// comes before AWS_COMMIT_ID, which Amplify passes to the build only: pages
// built with the commit and requests served without it would otherwise split
// one deploy into two releases.

const commit = (value: string | undefined) => (value && /^[0-9a-f]{7,40}$/i.test(value) ? value.slice(0, 12) : undefined);

let packageName: string | null | undefined;
let buildId: string | null | undefined;

const fileSystem = () => process.getBuiltinModule?.("node:fs") as typeof import("node:fs") | undefined;

// npm and pnpm set npm_package_name when they start the server; otherwise the
// package.json in the working folder (next start and standalone servers run
// from the project). Read once, without importing node:fs, so this file also
// loads where there is no file system.
function projectName() {
  if (packageName === undefined) {
    packageName = process.env.npm_package_name || null;
    try {
      const fs = fileSystem();
      if (!packageName && fs) packageName = JSON.parse(fs.readFileSync(`${process.cwd()}/package.json`, "utf8")).name || null;
    } catch {
      // No package.json: the app ID must be set.
    }
  }
  return packageName?.replace(/^@[^/]+\//, "").slice(0, 100) || undefined;
}

// .next/BUILD_ID, which the Next.js server itself needs to start.
function nextBuildId() {
  if (buildId === undefined) {
    buildId = null;
    try {
      const id = fileSystem()?.readFileSync(`${process.cwd()}/.next/BUILD_ID`, "utf8").trim();
      if (id && /^[\w-]{1,64}$/.test(id)) buildId = id;
    } catch {
      // Not built yet (next dev) or another layout: no release.
    }
  }
  return buildId ?? undefined;
}

export function webMonitorSettings() {
  return {
    url: process.env.WEB_MONITOR_URL?.trim().replace(/\/$/, "") || undefined,
    key: process.env.WEB_MONITOR_KEY || undefined,
    appId: process.env.WEB_MONITOR_APP_ID || process.env.NEXT_PUBLIC_WEB_MONITOR_APP_ID || projectName(),
    env: process.env.WEB_MONITOR_ENV || process.env.NEXT_PUBLIC_WEB_MONITOR_ENV || process.env.NODE_ENV,
    release:
      process.env.WEB_MONITOR_RELEASE ||
      process.env.NEXT_PUBLIC_WEB_MONITOR_RELEASE ||
      commit(process.env.VERCEL_GIT_COMMIT_SHA) ||
      (process.env.NODE_ENV === "production" ? nextBuildId() : undefined) ||
      commit(process.env.AWS_COMMIT_ID),
  };
}
