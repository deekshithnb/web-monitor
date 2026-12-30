import type { UpdateFilter } from "mongodb";
import { getStore } from "./db";
import { scrubText } from "./scrub";
import type { HealthSampleDoc, RollupDoc, RollupKind } from "./types";

// Server metrics stored as rollups: the site's package counts route
// responses, server actions and business events per minute, and sends one
// small item per name; health samples arrive one per instance every 30–60
// seconds. Here they are checked, limited per project, and merged into
// rollup documents per time bucket (5 minutes, 1 hour, 1 day) with $inc, so
// dashboards read a few hundred small documents instead of raw rows, and
// storage grows with the number of names and buckets, not with traffic.
// Old buckets expire through a TTL index on `expireAt`.

// Must match the package's metrics.ts (HIST_VERSION 1).
export const HIST_VERSION = 1;
export const DURATION_BOUNDS = [10, 25, 50, 75, 100, 150, 200, 300, 400, 600, 800, 1000, 1500, 2000, 3000, 4000, 6000, 8000, 12000, 20000, 30000];
export const SIZE_BOUNDS = [4096, 8192, 16384, 32768, 65536, 131072, 262144, 393216, 524288, 786432, 1048576, 1572864, 2097152, 4194304];

export const OTHER = "(other)";

export type Granularity = "5m" | "1h" | "1d";
export const GRAN_MS: Record<Granularity, number> = { "5m": 5 * 60_000, "1h": 3600_000, "1d": 86400_000 };

/** How long each bucket size is kept, in days (ROLLUP_DAYS_5M, _1H, _1D override). */
export function retentionFor(gran: Granularity) {
  const env = { "5m": process.env.ROLLUP_DAYS_5M, "1h": process.env.ROLLUP_DAYS_1H, "1d": process.env.ROLLUP_DAYS_1D }[gran];
  const days = Number(env);
  return Number.isFinite(days) && days > 0 ? days : { "5m": 2, "1h": 35, "1d": 400 }[gran];
}

/** Which bucket sizes each kind is kept at: 5-minute buckets only where alerts need them. */
export const GRANULARITIES: Record<RollupKind, Granularity[]> = {
  route: ["1h", "1d"],
  action: ["5m", "1h", "1d"],
  event: ["5m", "1h", "1d"],
  health: ["1h", "1d"],
};

/** Names kept per app and environment (and per parent name for reasons and properties). */
export const LIMITS = { route: 300, unnamedRoute: 30, action: 100, event: 50, reason: 50, prop: 10, value: 50 } as const;

/** MONITOR_FEATURES_OFF=routes,health,actions,events turns a feature's intake off. */
export function featureOff(kind: RollupKind) {
  const off = (process.env.MONITOR_FEATURES_OFF ?? "").split(",").map((s) => s.trim());
  return off.includes({ route: "routes", action: "actions", event: "events", health: "health" }[kind]);
}

// --- Reading untrusted items -----------------------------------------------

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const count = (v: unknown, max = 1_000_000) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.min(Math.round(v), max) : 0);
const amount = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
/** A map key MongoDB can store as a field name, short and scrubbed. */
const key = (v: unknown, max = 80) => scrubText(String(v), max).replace(/[.$]/g, "_").trim() || "?";

export type Histogram = { s: number; x: number; h: Record<string, number> };

function readHistogram(v: unknown, bounds: number[]): Histogram | undefined {
  if (!isObj(v) || !isObj(v.h)) return undefined;
  const h: Record<string, number> = {};
  for (const [i, n] of Object.entries(v.h)) {
    const index = Number(i);
    if (Number.isInteger(index) && index >= 0 && index <= bounds.length && count(n)) h[index] = count(n);
  }
  return { s: amount(v.s) ?? 0, x: amount(v.x) ?? 0, h };
}

function readCounts(v: unknown, maxKeys = 20) {
  const out: Record<string, number> = {};
  if (!isObj(v)) return out;
  for (const [k, n] of Object.entries(v).slice(0, maxKeys)) if (count(n)) out[key(k)] = (out[key(k)] ?? 0) + count(n);
  return out;
}

/** One rollup increment, as read from an ingest item, before limits are applied. */
export type RollupInput = {
  kind: RollupKind;
  app: string;
  env: string;
  name: string;
  variant?: string;
  /** A route Next.js did not name: its path with ids grouped. Limited separately. */
  unnamed?: boolean;
  t: Date;
  n: number;
  data: Obj;
};

const VARIANTS = new Set(["document", "data", "api"]);
const MAX_AGE_MS = 7 * 86400_000;

function readTime(v: unknown) {
  const ms = amount(v);
  return ms && Math.abs(ms - Date.now()) < MAX_AGE_MS ? new Date(ms) : new Date();
}

/** A route, action or event item from the package, checked; null when unusable. */
export function readRollupItem(kind: "route" | "action" | "event", data: unknown, app: string, env: string): RollupInput | null {
  if (!isObj(data) || data.v !== HIST_VERSION) return null;
  const n = count(data.n);
  const rawName = typeof data.name === "string" ? data.name : "";
  if (!n || !rawName) return null;
  // Route patterns keep their dots and brackets: they are stored as values, never as field names.
  const name = kind === "route" ? scrubText(rawName.split(/[?#]/)[0], 200) || "/" : key(rawName, 64);
  const base = { kind, app, env, name, t: readTime(data.t), n };
  if (kind === "route") {
    const variant = typeof data.variant === "string" && VARIANTS.has(data.variant) ? data.variant : null;
    if (!variant) return null;
    return {
      ...base,
      variant,
      ...(data.unnamed === true ? { unnamed: true } : {}),
      data: {
        status: readCounts(data.status, 6),
        policy: readCounts(data.policy, 6),
        cdn: count(data.cdn),
        smax: count(data.smax),
        swr: count(data.swr),
        isr: readCounts(data.isr, 4),
        comp: count(data.comp),
        cold: count(data.cold),
        bytes: readHistogram(data.bytes, SIZE_BOUNDS),
        ttfb: readHistogram(data.ttfb, DURATION_BOUNDS),
        dur: readHistogram(data.dur, DURATION_BOUNDS),
      },
    };
  }
  if (kind === "action") {
    return { ...base, data: { fail: count(data.fail), err: count(data.err), dur: readHistogram(data.dur, DURATION_BOUNDS), reasons: readCounts(data.reasons, 11) } };
  }
  const props: Obj = {};
  if (isObj(data.props)) {
    for (const [k, p] of Object.entries(data.props).slice(0, LIMITS.prop)) {
      if (!/^[a-z][a-z0-9_]{0,31}$/.test(k) || !isObj(p)) continue;
      if (isObj(p.num)) {
        const s = amount(p.num.s);
        const pn = count(p.num.n);
        if (s !== undefined && pn) props[k] = { num: { s, n: pn, mn: amount(p.num.mn) ?? s, mx: amount(p.num.mx) ?? s } };
      } else if (isObj(p.cat)) {
        props[k] = { cat: readCounts(p.cat, 21) };
      }
    }
  }
  return { ...base, data: { props } };
}

/** A health sample from the package, checked; null when unusable. */
export function readHealthItem(data: unknown, app: string, env: string): HealthSampleDoc | null {
  if (!isObj(data) || typeof data.inst !== "string" || !/^[a-z0-9]{4,16}$/.test(data.inst)) return null;
  const rss = amount(data.rss);
  if (rss === undefined) return null;
  const drop = readCounts(data.drop, 6);
  return {
    ts: readTime(data.t),
    app,
    env,
    inst: data.inst,
    start: readTime(data.start),
    cold: data.cold === true,
    up: count(data.up, 10 ** 9),
    rss,
    heap: amount(data.heap),
    heapTotal: amount(data.heapTotal),
    eld50: amount(data.eld50),
    eld99: amount(data.eld99),
    eldMax: amount(data.eldMax),
    cpu: amount(data.cpu) === undefined ? undefined : Math.min(1, Math.max(0, amount(data.cpu)!)),
    drop: Object.keys(drop).length ? drop : undefined,
    queued: count(data.queued),
    sendMs: amount(data.sendMs),
    bytes: amount(data.bytes),
    sampleRate: amount(data.sampleRate),
  };
}

// --- Limits (catalog) ---------------------------------------------------------

const CATALOG_REFRESH_MS = 5 * 60_000;
const TOUCH_EVERY_MS = 86400_000;
/** Most names one app and environment can have in the catalog; also caps the one query that loads them. */
const MAX_CATALOG = 20_000;
type Project = { scopes: Map<string, Set<string>>; loadedAt: number; touched: Map<string, number> };
const projects = new Map<string, Project>();

/** All limit scopes of one app and environment, loaded in one query and cached for five minutes. */
async function project(prefix: string, now: number) {
  let p = projects.get(prefix);
  if (!p || now - p.loadedAt > CATALOG_REFRESH_MS) {
    const s = await getStore();
    const docs = await s.catalog.find({ prefix }, { projection: { scope: 1, v: 1 } }).limit(MAX_CATALOG).toArray();
    const scopes = new Map<string, Set<string>>();
    for (const d of docs) {
      const set = scopes.get(d.scope) ?? new Set<string>();
      set.add(d.v);
      scopes.set(d.scope, set);
    }
    p = { scopes, loadedAt: now, touched: p?.touched ?? new Map() };
    projects.set(prefix, p);
  }
  return p;
}

/**
 * `name` if the scope has room for it (or already has it), else "(other)".
 * `prefix` is "app|env"; `scope` names the list within it ("route",
 * "reason|addToCart", …). Names are kept in the catalog collection, so the
 * limit holds across monitor instances (give or take a few names when
 * instances race); each instance loads a project's whole catalog in one
 * query and caches it for five minutes.
 */
export async function admit(prefix: string, scope: string, name: string, limit: number): Promise<{ name: string; dropped: boolean }> {
  if (name === OTHER) return { name, dropped: false };
  const now = Date.now();
  const p = await project(prefix, now);
  const fullScope = `${prefix}|${scope}`;
  const names = p.scopes.get(fullScope) ?? new Set<string>();
  p.scopes.set(fullScope, names);
  if (!names.has(name) && names.size >= limit) return { name: OTHER, dropped: true };
  const touchKey = `${fullScope}|${name}`;
  if (!names.has(name) || now - (p.touched.get(touchKey) ?? 0) > TOUCH_EVERY_MS) {
    names.add(name);
    p.touched.set(touchKey, now);
    const s = await getStore();
    await s.catalog.updateOne({ _id: touchKey }, { $set: { prefix, scope: fullScope, v: name, lastSeen: new Date(now) } }, { upsert: true });
  }
  return { name, dropped: false };
}

/** Forgets cached catalogs; for tests. */
export const resetCatalogCache = () => projects.clear();

async function limitInput(r: RollupInput): Promise<{ input: RollupInput; dropped: number }> {
  let dropped = 0;
  const prefix = `${r.app}|${r.env}`;
  const base = r.kind;
  const top = r.unnamed
    ? await admit(prefix, "route-unnamed", r.name, LIMITS.unnamedRoute)
    : await admit(prefix, base, r.name, LIMITS[r.kind as "route" | "action" | "event"]);
  if (top.dropped) dropped++;
  const out: RollupInput = { ...r, name: top.name, data: { ...r.data } };
  if (r.kind === "action" && isObj(r.data.reasons)) {
    const reasons: Record<string, number> = {};
    for (const [reason, n] of Object.entries(r.data.reasons as Record<string, number>)) {
      const a = await admit(prefix, `${base}|reason|${out.name}`, reason, LIMITS.reason);
      if (a.dropped) dropped++;
      reasons[a.name] = (reasons[a.name] ?? 0) + n;
    }
    out.data.reasons = reasons;
  }
  if (r.kind === "event" && isObj(r.data.props)) {
    const props: Obj = {};
    for (const [prop, p] of Object.entries(r.data.props as Record<string, Obj>)) {
      const a = await admit(prefix, `${base}|prop|${out.name}`, prop, LIMITS.prop);
      if (a.dropped) {
        dropped++;
        continue;
      }
      if (isObj(p.cat)) {
        const cat: Record<string, number> = {};
        for (const [value, n] of Object.entries(p.cat as Record<string, number>)) {
          const v = await admit(prefix, `${base}|value|${out.name}|${prop}`, value, LIMITS.value);
          if (v.dropped) dropped++;
          cat[v.name] = (cat[v.name] ?? 0) + n;
        }
        props[prop] = { cat };
      } else props[prop] = p;
    }
    out.data.props = props;
  }
  return { input: out, dropped };
}

// --- Writing rollups ----------------------------------------------------------

type Update = { $inc: Record<string, number>; $max: Record<string, number>; $min: Record<string, number> };

function addHistogram(u: Update, field: string, h: unknown) {
  if (!isObj(h)) return;
  const hist = h as Histogram;
  if (hist.s) u.$inc[`${field}.s`] = (u.$inc[`${field}.s`] ?? 0) + hist.s;
  if (hist.x) u.$max[`${field}.x`] = Math.max(u.$max[`${field}.x`] ?? 0, hist.x);
  for (const [i, n] of Object.entries(hist.h)) u.$inc[`${field}.h.${i}`] = (u.$inc[`${field}.h.${i}`] ?? 0) + n;
}

function addCounts(u: Update, field: string, counts: unknown) {
  if (!isObj(counts)) return;
  for (const [k, n] of Object.entries(counts)) if (typeof n === "number" && n) u.$inc[`${field}.${k}`] = (u.$inc[`${field}.${k}`] ?? 0) + n;
}

/** The $inc / $max / $min parts of one input's update. Exported for tests. */
export function updateFor(r: RollupInput): Update {
  const u: Update = { $inc: { n: r.n }, $max: {}, $min: {} };
  const d = r.data;
  const plain = (field: string) => {
    if (typeof d[field] === "number" && d[field]) u.$inc[field] = d[field] as number;
  };
  if (r.kind === "route") {
    for (const f of ["cdn", "smax", "swr", "comp", "cold"]) plain(f);
    for (const f of ["status", "policy", "isr"]) addCounts(u, f, d[f]);
    for (const f of ["bytes", "ttfb", "dur"]) addHistogram(u, f, d[f]);
  } else if (r.kind === "action") {
    plain("fail");
    plain("err");
    addHistogram(u, "dur", d.dur);
    addCounts(u, "reasons", d.reasons);
  } else if (r.kind === "event" && isObj(d.props)) {
    for (const [prop, p] of Object.entries(d.props as Record<string, Obj>)) {
      if (isObj(p.num)) {
        const num = p.num as { s: number; n: number; mn: number; mx: number };
        u.$inc[`props.${prop}.s`] = num.s;
        u.$inc[`props.${prop}.c`] = num.n;
        u.$min[`props.${prop}.mn`] = num.mn;
        u.$max[`props.${prop}.mx`] = num.mx;
      } else addCounts(u, `props.${prop}.v`, p.cat);
    }
  } else if (r.kind === "health") {
    for (const f of ["rss", "heap", "eld99", "cpu", "sendMs"]) {
      const v = d[f];
      if (typeof v !== "number") continue;
      u.$inc[`${f}.s`] = v;
      u.$inc[`${f}.c`] = 1;
      u.$max[`${f}.x`] = v;
    }
    if (typeof d.heapTotal === "number") u.$max["heapTotal.x"] = d.heapTotal;
    if (d.cold) u.$inc.cold = 1;
    addCounts(u, "drop", d.drop);
  }
  return u;
}

const bucketStart = (t: Date, gran: Granularity) => new Date(Math.floor(t.getTime() / GRAN_MS[gran]) * GRAN_MS[gran]);

/** The document id: one per kind, bucket size, bucket, app, environment, variant and name. */
export const rollupId = (r: Pick<RollupInput, "kind" | "app" | "env" | "variant" | "name">, gran: Granularity, t: Date) =>
  `${r.kind}|${gran}|${bucketStart(t, gran).getTime()}|${r.app}|${r.env}|${r.variant ?? ""}|${r.name}`;

/**
 * Applies inputs to their rollups: limits first (names over a limit fold into
 * "(other)"), then one upsert per input and bucket size, in a single
 * unordered bulk write. Returns how many names were folded or dropped.
 */
export async function applyRollups(inputs: RollupInput[]) {
  if (!inputs.length) return { dropped: 0 };
  const s = await getStore();
  let dropped = 0;
  const ops: { updateOne: { filter: { _id: string }; update: UpdateFilter<RollupDoc>; upsert: true } }[] = [];
  for (const raw of inputs) {
    const limited = raw.kind === "health" ? { input: raw, dropped: 0 } : await limitInput(raw);
    dropped += limited.dropped;
    const r = limited.input;
    const u = updateFor(r);
    for (const gran of GRANULARITIES[r.kind]) {
      const t = bucketStart(r.t, gran);
      const update: Record<string, unknown> = {
        $inc: u.$inc,
        $setOnInsert: {
          kind: r.kind,
          gran,
          t,
          app: r.app,
          env: r.env,
          name: r.name,
          ...(r.variant ? { variant: r.variant } : {}),
          ...(r.unnamed ? { unnamed: true } : {}),
          expireAt: new Date(t.getTime() + GRAN_MS[gran] + retentionFor(gran) * 86400_000),
        },
      };
      if (Object.keys(u.$max).length) update.$max = u.$max;
      if (Object.keys(u.$min).length) update.$min = u.$min;
      ops.push({ updateOne: { filter: { _id: rollupId(r, gran, r.t) }, update: update as UpdateFilter<RollupDoc>, upsert: true } });
    }
  }
  await s.rollups.bulkWrite(ops, { ordered: false });
  return { dropped };
}

/** A health sample as a rollup input, so health has hourly and daily figures beyond the raw 7 days. */
export const healthInput = (h: HealthSampleDoc): RollupInput => ({
  kind: "health",
  app: h.app,
  env: h.env,
  name: "server",
  t: h.ts,
  n: 1,
  data: { rss: h.rss, heap: h.heap, heapTotal: h.heapTotal, eld99: h.eld99, cpu: h.cpu, sendMs: h.sendMs, cold: h.cold, drop: h.drop },
});

// --- Reading rollups ----------------------------------------------------------

/** A percentile (0–1) from histogram buckets, interpolated inside the bucket; null without data. */
export function quantile(h: { h?: Record<string, number>; x?: number } | undefined, q: number, bounds: number[]): number | null {
  const buckets = Object.entries(h?.h ?? {})
    .map(([i, n]) => [Number(i), n] as const)
    .filter(([, n]) => n > 0)
    .sort((a, b) => a[0] - b[0]);
  const total = buckets.reduce((a, [, n]) => a + n, 0);
  if (!total) return null;
  const target = q * total;
  let seen = 0;
  for (const [i, n] of buckets) {
    if (seen + n >= target) {
      const low = i === 0 ? 0 : bounds[i - 1];
      const high = i < bounds.length ? bounds[i] : Math.max(h?.x ?? low, low);
      const value = low + ((target - seen) / n) * (high - low);
      return Math.min(value, h?.x || value);
    }
    seen += n;
  }
  return h?.x ?? null;
}

/** Adds histogram b into a (both stored shapes). */
export function mergeHistograms(a: Histogram, b: Partial<Histogram> | undefined) {
  if (!b) return a;
  a.s += b.s ?? 0;
  a.x = Math.max(a.x, b.x ?? 0);
  for (const [i, n] of Object.entries(b.h ?? {})) a.h[i] = (a.h[i] ?? 0) + n;
  return a;
}

export const emptyHistogram = (): Histogram => ({ s: 0, x: 0, h: {} });

/** The bucket size to read for a time range: 5 minutes for an hour, hourly up to a month, else daily. */
export function granularityFor(kind: RollupKind, rangeMs: number): Granularity {
  if (rangeMs <= 3600_000 && GRANULARITIES[kind].includes("5m")) return "5m";
  return rangeMs <= 35 * 86400_000 ? "1h" : "1d";
}

/** Rollups of one kind in a time range (whole buckets overlapping it); `gran` overrides the bucket size. */
export async function readRollups(kind: RollupKind, filters: { from: Date; to: Date; env: string }, extra: Record<string, unknown> = {}, granOverride?: Granularity) {
  const s = await getStore();
  const gran = granOverride ?? granularityFor(kind, filters.to.getTime() - filters.from.getTime());
  const docs = await s.rollups
    .find({
      kind,
      gran,
      t: { $gte: new Date(Math.floor(filters.from.getTime() / GRAN_MS[gran]) * GRAN_MS[gran]), $lte: filters.to },
      ...(filters.env !== "all" ? { env: filters.env } : {}),
      ...extra,
    })
    .toArray();
  return { gran, docs };
}
