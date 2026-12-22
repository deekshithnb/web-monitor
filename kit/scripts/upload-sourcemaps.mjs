#!/usr/bin/env node
/**
 * Uploads a build's browser source maps to the web monitor, so minified
 * browser errors show their original file, line and function. Run it after
 * the build, in the same pipeline, with the release the build was made for.
 *
 *   node scripts/upload-sourcemaps.mjs --dir .next/static --url-prefix /_next/static --delete
 *
 * Options (each also read from an environment variable):
 *   --url <monitor URL>          WEB_MONITOR_URL
 *   --key <source map key>       WEB_MONITOR_SOURCEMAP_KEY (the monitor's SOURCEMAP_KEY)
 *   --app <app id>               WEB_MONITOR_APP_ID or NEXT_PUBLIC_WEB_MONITOR_APP_ID
 *   --release <release>          WEB_MONITOR_RELEASE, NEXT_PUBLIC_WEB_MONITOR_RELEASE, or the Vercel commit
 *   --dir <folder>               build output that holds the .js files and their maps
 *   --url-prefix <path>          URL path the folder is served at ("/_next/static" for .next/static, "/" for dist/)
 *   --delete                     remove the .map files after uploading, so they are not public
 *
 * Each script's map is found through its sourceMappingURL comment (a file or
 * an inline data: URL), or else as "<script>.map".
 *   --strict                     exit with an error when an upload fails (default: warn, so a
 *                                monitor outage never fails a deploy)
 *   --dry-run                    list what would be uploaded
 *
 * No dependencies; Node.js 18 or later.
 */

import { readdir, readFile, unlink } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { gzipSync } from "node:zlib";

const CONCURRENCY = 4;

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const name = arg.slice(2);
    if (["delete", "strict", "dry-run", "help"].includes(name)) opts[name] = true;
    else opts[name] = argv[++i];
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
const env = process.env;
// The deployed commit on Vercel and AWS Amplify, like the Next.js kit and mark-deploy.mjs.
const commit = (value) => (value && /^[0-9a-f]{7,40}$/i.test(value) ? value.slice(0, 12) : undefined);
const config = {
  url: (opts.url ?? env.WEB_MONITOR_URL ?? "").trim().replace(/\/$/, ""),
  key: opts.key ?? env.WEB_MONITOR_SOURCEMAP_KEY ?? "",
  app: opts.app ?? env.WEB_MONITOR_APP_ID ?? env.NEXT_PUBLIC_WEB_MONITOR_APP_ID ?? "",
  // Same order as the Next.js kit, so the upload matches what the browser reports.
  release: opts.release || env.WEB_MONITOR_RELEASE || env.NEXT_PUBLIC_WEB_MONITOR_RELEASE || commit(env.VERCEL_GIT_COMMIT_SHA) || commit(env.AWS_COMMIT_ID) || "",
  dir: opts.dir ?? "",
  prefix: `/${(opts["url-prefix"] ?? "/").replace(/^\/+|\/+$/g, "")}`.replace(/\/$/, ""),
};

// A missing setting is a pipeline mistake and stops it; a problem reaching
// the monitor only warns unless --strict.
const misconfigured = (message) => {
  console.error(`upload-sourcemaps: ${message}`);
  process.exit(1);
};
const fail = (message) => {
  console.error(`upload-sourcemaps: ${message}`);
  process.exit(opts.strict ? 1 : 0);
};

if (opts.help) {
  console.log("See the comment at the top of this file for options.");
  process.exit(0);
}
if (!config.url) {
  console.log("upload-sourcemaps: WEB_MONITOR_URL is not set; monitoring is off, nothing uploaded");
  process.exit(0);
}
if (!config.key) misconfigured("set --key or WEB_MONITOR_SOURCEMAP_KEY (the monitor's SOURCEMAP_KEY)");
if (!config.app) misconfigured("set --app or WEB_MONITOR_APP_ID");
if (!config.release) misconfigured("set --release or WEB_MONITOR_RELEASE; it must match the release the browser script reports");
if (!config.dir) misconfigured("set --dir, the build folder that holds the scripts and their .map files");

async function findFiles(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await findFiles(path)));
    else out.push(path);
  }
  return out;
}

// The last sourceMappingURL comment of a script names its map. Bundlers do
// not always call it "<script>.map" (Turbopack gives maps their own names),
// and some inline the map as a data: URL.
const MAPPING_URL = /\/\/[#@]\s*sourceMappingURL=(\S+)\s*$/;

async function mapFor(script, files) {
  const text = await readFile(script, "utf8");
  const comment = MAPPING_URL.exec(text.slice(-2000).trimEnd())?.[1];
  if (comment?.startsWith("data:")) {
    const [meta, data = ""] = comment.slice(5).split(",", 2);
    return { inline: meta.endsWith(";base64") ? Buffer.from(data, "base64") : Buffer.from(decodeURIComponent(data)) };
  }
  if (comment && !/^[a-z]+:/i.test(comment)) {
    const file = join(dirname(script), decodeURIComponent(comment.split(/[?#]/)[0]));
    if (files.has(file)) return { file };
  }
  return files.has(`${script}.map`) ? { file: `${script}.map` } : null;
}

let items = [];
try {
  const all = await findFiles(config.dir);
  const files = new Set(all);
  for (const script of all.filter((f) => /\.[cm]?js$/.test(f))) {
    const map = await mapFor(script, files);
    if (map) items.push({ script, ...map });
  }
} catch (err) {
  misconfigured(`cannot read ${config.dir}: ${err.message}`);
}
if (!items.length) {
  fail(
    `no source maps for the scripts in ${config.dir}. Turn on browser source maps in the build ` +
      "(Next.js: productionBrowserSourceMaps: true; Vite: build.sourcemap: true).",
  );
}

// "chunks/app.js" in the folder served at "/_next/static" is the script at
// "/_next/static/chunks/app.js"; the monitor matches stack frames by that path.
const scriptUrlPath = (file) => `${config.prefix}/${relative(config.dir, file).split(sep).join("/")}`;

console.log(
  `upload-sourcemaps: ${items.length} maps for ${config.app} ${config.release} → ${config.url}${opts["dry-run"] ? " (dry run)" : ""}`,
);

let uploaded = 0;
let failed = 0;
let bytes = 0;
// Map files whose upload failed are kept, so the upload can be retried.
const keep = new Set();

async function upload(item) {
  const path = scriptUrlPath(item.script);
  if (opts["dry-run"]) {
    console.log(`  ${path}  ←  ${item.file ? relative(config.dir, item.file) : "inline map"}`);
    return;
  }
  const body = gzipSync(item.inline ?? (await readFile(item.file)));
  const query = new URLSearchParams({ app: config.app, release: config.release, path });
  try {
    const res = await fetch(`${config.url}/api/sourcemaps?${query}`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${config.key}`, "Content-Type": "application/gzip" },
      body,
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
    uploaded++;
    bytes += body.length;
  } catch (err) {
    failed++;
    if (item.file) keep.add(item.file);
    console.error(`  failed ${path}: ${err.message}`);
  }
}

const queue = [...items];
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    while (queue.length) await upload(queue.shift());
  }),
);

let deleted = 0;
if (opts.delete && !opts["dry-run"]) {
  for (const file of new Set(items.map((i) => i.file).filter(Boolean))) {
    if (keep.has(file)) continue;
    await unlink(file).catch(() => {});
    deleted++;
  }
}

if (!opts["dry-run"]) {
  console.log(
    `upload-sourcemaps: uploaded ${uploaded} (${(bytes / 1024 / 1024).toFixed(1)} MB gzipped)` +
      `${failed ? `, ${failed} failed` : ""}${opts.delete ? `; deleted ${deleted} local .map files` : ""}`,
  );
}
if (failed && opts.strict) process.exit(1);
