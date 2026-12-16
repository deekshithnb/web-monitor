import { gunzipSync, gzipSync } from "node:zlib";
import { FlattenMap, originalPositionFor, sourceContentFor, type TraceMap } from "@jridgewell/trace-mapping";
import { getStore, retentionDays } from "./db";
import { blobStore } from "./sourcemap-storage";
import type { SourceMapDoc } from "./types";

// Source maps uploaded per app and release, and turning minified browser
// stack traces back into original file, line and function names when an
// issue is viewed. Maps are matched by the URL path of the script
// ("/_next/static/chunks/a1b2.js"), so the site's domain or CDN does not
// matter.

export const MAX_UPLOAD_BYTES = 20 * 1024 ** 2;
export const MAX_RAW_BYTES = 100 * 1024 ** 2;
// The newest releases keep their maps however old they are, so a site that
// has not deployed for a while still gets readable stacks.
const KEEP_RELEASES = 5;

export class SourceMapError extends Error {}

/** Keeps the path part of a script URL; query strings and fragments are dropped. */
export function scriptPath(url: string) {
  try {
    return new URL(url, "http://x").pathname;
  } catch {
    return null;
  }
}

const objectKey = (app: string, release: string, path: string) =>
  `${encodeURIComponent(app)}/${encodeURIComponent(release)}${path}.map.gz`;

/** Validates and stores one map. `body` may be gzipped or plain JSON. */
export async function saveSourceMap(app: string, release: string, path: string, body: Buffer) {
  const gzipped = body[0] === 0x1f && body[1] === 0x8b;
  let raw: Buffer;
  try {
    raw = gzipped ? gunzipSync(body, { maxOutputLength: MAX_RAW_BYTES }) : body;
  } catch {
    throw new SourceMapError(`Could not unzip the map, or it is over ${MAX_RAW_BYTES / 1024 ** 2} MB`);
  }
  let map: unknown;
  try {
    map = JSON.parse(raw.toString("utf8"));
  } catch {
    throw new SourceMapError("The body is not a JSON source map");
  }
  // Index maps ("sections", which Turbopack writes) are accepted too.
  const m = map as { version?: unknown; mappings?: unknown; sections?: unknown };
  if (m.version !== 3 || (typeof m.mappings !== "string" && !Array.isArray(m.sections))) {
    throw new SourceMapError("Not a version 3 source map");
  }

  const stored = gzipped ? body : gzipSync(raw);
  const store = await blobStore();
  const key = objectKey(app, release, path);
  await store.put(key, stored);

  const s = await getStore();
  const doc: SourceMapDoc = {
    app,
    release,
    path,
    storage: store.kind,
    objectKey: key,
    bytes: stored.length,
    rawBytes: raw.length,
    uploadedAt: new Date(),
  };
  const previous = await s.sourcemaps.findOneAndReplace({ app, release, path }, doc, { upsert: true });
  // A re-upload stored elsewhere (the storage setting changed) leaves the old copy behind.
  if (previous && previous.storage !== store.kind) {
    await (await blobStore(previous.storage)).delete(previous.objectKey).catch(() => {});
  }
  forget(doc);
  void pruneOldReleases(app).catch((err) => console.error("Source map cleanup failed:", err));
  return { bytes: doc.bytes, rawBytes: doc.rawBytes };
}

export async function listSourceMaps(app: string, release: string) {
  const s = await getStore();
  return s.sourcemaps
    .find({ app, release }, { projection: { _id: 0, path: 1, bytes: 1, rawBytes: 1, uploadedAt: 1 } })
    .sort({ path: 1 })
    .toArray();
}

export async function deleteSourceMaps(filter: { app: string; release?: string }) {
  const s = await getStore();
  const docs = await s.sourcemaps.find(filter).toArray();
  for (const doc of docs) {
    await (await blobStore(doc.storage)).delete(doc.objectKey).catch(() => {});
    forget(doc);
  }
  if (docs.length) await s.sourcemaps.deleteMany({ _id: { $in: docs.map((d) => d._id) } });
  return docs.length;
}

let lastPrune = 0;

// Maps of releases older than the retention period are removed, except for
// the newest few releases. Runs at most every ten minutes per server.
async function pruneOldReleases(app: string) {
  if (Date.now() - lastPrune < 10 * 60_000) return;
  lastPrune = Date.now();
  const s = await getStore();
  const releases = await s.sourcemaps
    .aggregate<{ _id: string; last: Date }>([
      { $match: { app } },
      { $group: { _id: "$release", last: { $max: "$uploadedAt" } } },
      { $sort: { last: -1 } },
    ])
    .toArray();
  const cutoff = Date.now() - retentionDays() * 86400_000;
  for (const r of releases.slice(KEEP_RELEASES)) {
    if (r.last.getTime() < cutoff) await deleteSourceMaps({ app, release: r._id });
  }
}

// ---------------------------------------------------------------------------
// Resolving stack traces

export type OriginalPosition = {
  source: string;
  line: number;
  column: number;
  /** Original function name, when the map allows finding it. */
  functionName?: string;
  /** Framework or node_modules code rather than the app's own. */
  library: boolean;
  /** A few lines around the position, when the map includes the source. */
  context?: { first: number; lines: string[] };
};

export type StackFrame = {
  raw: string;
  fn?: string;
  url?: string;
  line?: number;
  column?: number;
  original?: OriginalPosition;
};

export type ResolvedStack = {
  frames: StackFrame[];
  /** Frames that were mapped to original source. */
  mapped: number;
  /** Script paths in the stack that have no uploaded map. */
  missing: string[];
};

// Chrome: "    at fn (https://x/a.js:1:2)" or "    at https://x/a.js:1:2".
// Firefox and Safari: "fn@https://x/a.js:1:2".
const CHROME_FRAME = /^\s*at (?:(.+?) \()?((?:https?|file|blob):\/\/[^\s)]+|\/[^\s):]+[^\s)]*):(\d+):(\d+)\)?\s*$/;
const GECKO_FRAME = /^\s*(.*?)@((?:https?|file|blob):\/\/[^\s]+|\/[^\s:]+[^\s]*):(\d+):(\d+)\s*$/;

export function parseStack(stack: string): StackFrame[] {
  return stack.split("\n").map((raw) => {
    const m = CHROME_FRAME.exec(raw) ?? GECKO_FRAME.exec(raw);
    if (!m) return { raw };
    return { raw, fn: m[1] || undefined, url: m[2], line: Number(m[3]), column: Number(m[4]) };
  });
}

// Bundlers prefix sources with their own schemes.
const cleanSource = (source: string) =>
  source
    .replace(/^(webpack|turbopack):\/\/(_N_E\/|\/?\[project\]\/|\/)?/, "")
    .replace(/^file:\/\//, "")
    .replace(/^\.\//, "")
    .replace(/\?.*$/, "");
const isLibrary = (source: string) => /node_modules|^\[turbopack\]|^webpack\/|next\/dist\//.test(source);

const CONTEXT_LINES = 3;

/**
 * Resolves the stacks of one app's errors. Maps are loaded once per script
 * and release per call, and parsed maps are cached across requests.
 */
export function createStackResolver(app: string) {
  const lookups = new Map<string, Promise<LoadedMap | null>>();
  const mapFor = (release: string | undefined, path: string) => {
    const key = `${release ?? ""}|${path}`;
    if (!lookups.has(key)) lookups.set(key, findMap(app, release, path).catch(() => null));
    return lookups.get(key)!;
  };

  return async function resolve(stack: string | undefined, release: string | undefined): Promise<ResolvedStack | null> {
    if (!stack) return null;
    const frames = parseStack(stack);
    if (!frames.some((f) => f.url)) return null;
    const missing = new Set<string>();
    let mapped = 0;
    for (const frame of frames) {
      const path = frame.url ? scriptPath(frame.url) : null;
      if (!path || !frame.line || !frame.column) continue;
      const loaded = await mapFor(release, path);
      if (!loaded) {
        missing.add(path);
        continue;
      }
      // Browsers count columns from 1; source maps from 0.
      const pos = originalPositionFor(loaded.map, { line: frame.line, column: frame.column - 1 });
      if (pos.source === null || pos.line === null) continue;
      const source = cleanSource(pos.source);
      frame.original = {
        source,
        line: pos.line,
        column: (pos.column ?? 0) + 1,
        library: isLibrary(source),
        context: contextFor(loaded, pos.source, pos.line),
      };
      frame.original.functionName = enclosingFunction(sourceLines(loaded, pos.source), pos.line);
      mapped++;
    }
    return { frames, mapped, missing: [...missing] };
  };
}

function sourceLines(loaded: LoadedMap, source: string) {
  let lines = loaded.lines.get(source);
  if (lines === undefined) {
    lines = sourceContentFor(loaded.map, source)?.split("\n") ?? null;
    loaded.lines.set(source, lines);
  }
  return lines;
}

function contextFor(loaded: LoadedMap, source: string, line: number) {
  const lines = sourceLines(loaded, source);
  if (!lines) return undefined;
  const first = Math.max(1, line - CONTEXT_LINES);
  return { first, lines: lines.slice(first - 1, line + CONTEXT_LINES).map((l) => l.slice(0, 300)) };
}

// Minified code renames functions, and maps seldom name the function a
// position is in, so the original source is read upward from the position
// to the nearest function definition.
const FUNCTION_PATTERNS = [
  /\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/,
  /\b([A-Za-z_$][\w$]*)\s*[:=]\s*(?:async\s+)?(?:function\b|(?:\([^()]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=>)/,
  /^\s*(?:(?:public|private|protected|static|async|get|set)\s+)*([A-Za-z_$][\w$]*)\s*\([^()]*\)\s*(?::[^{]+)?\{\s*$/,
];
const NOT_FUNCTIONS = new Set(["if", "for", "while", "switch", "catch", "return", "with", "constructor"]);
const SCAN_LINES = 200;

function enclosingFunction(lines: string[] | null, line: number) {
  if (!lines) return undefined;
  for (let n = line - 1; n >= 0 && n >= line - SCAN_LINES; n--) {
    const text = lines[n];
    if (!text) continue;
    for (const pattern of FUNCTION_PATTERNS) {
      const name = pattern.exec(text)?.[1];
      if (name && !NOT_FUNCTIONS.has(name)) return name;
    }
  }
  return undefined;
}

type LoadedMap = { map: TraceMap; lines: Map<string, string[] | null>; rawBytes: number };

// Bundlers put a content hash in chunk names, so a map found under the same
// name in another release describes the same file. Names without a hash
// ("/js/app.js") only match within their own release.
const isHashedName = (basename: string) =>
  basename
    .replace(/\.m?js$/, "")
    .split(/[.~-]/)
    .some((part) => part.length >= 8 && /\d/.test(part) && /[a-z]/i.test(part));

async function findMap(app: string, release: string | undefined, path: string): Promise<LoadedMap | null> {
  const s = await getStore();
  const basename = path.slice(path.lastIndexOf("/") + 1);
  const doc =
    (release ? await s.sourcemaps.findOne({ app, release, path }) : null) ??
    (isHashedName(basename) ? await s.sourcemaps.findOne({ app, path }, { sort: { uploadedAt: -1 } }) : null);
  return doc ? loadMap(doc) : null;
}

// Parsed maps, most recently used last. Large apps have maps of several MB,
// so the cache is bounded by their raw size.
type CacheEntry = { loading: Promise<LoadedMap | null>; rawBytes: number };
const parsed = ((globalThis as typeof globalThis & { __webMonitorMaps?: Map<string, CacheEntry> }).__webMonitorMaps ??=
  new Map());
const CACHE_RAW_BYTES = 200 * 1024 ** 2;
const cacheKey = (doc: Pick<SourceMapDoc, "storage" | "objectKey">) => `${doc.storage}:${doc.objectKey}`;
const cachedBytes = () => [...parsed.values()].reduce((sum, e) => sum + e.rawBytes, 0);

function forget(doc: Pick<SourceMapDoc, "storage" | "objectKey">) {
  parsed.delete(cacheKey(doc));
}

function loadMap(doc: SourceMapDoc): Promise<LoadedMap | null> {
  const key = cacheKey(doc);
  const hit = parsed.get(key);
  if (hit) {
    parsed.delete(key);
    parsed.set(key, hit);
    return hit.loading;
  }
  const loading = (async () => {
    const body = await (await blobStore(doc.storage)).get(doc.objectKey);
    if (!body) return null;
    // FlattenMap reads both plain and sectioned maps.
    const map = new FlattenMap(gunzipSync(body).toString("utf8"));
    return { map, lines: new Map(), rawBytes: doc.rawBytes };
  })().catch((err) => {
    console.error("Failed to load source map:", err);
    parsed.delete(key);
    return null;
  });
  parsed.set(key, { loading, rawBytes: doc.rawBytes });
  for (const [oldKey] of parsed) {
    if (oldKey === key || cachedBytes() <= CACHE_RAW_BYTES) break;
    parsed.delete(oldKey);
  }
  return loading;
}
