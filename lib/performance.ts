import { getStore } from "./db";
import { bucketStart, fillBuckets, firstParam, matchFilters, parseFilters, type Filters } from "./filters";
import { THRESHOLDS, VITAL_NAMES, type VitalName } from "./insights";
import { rate, type Rating } from "./overview";

// Web vitals per route, from the browser script's `vital` events. Values are
// the 75th percentile (p75), the figure Google uses to rate a page.

const ROUTE_LIMIT = 100;
const TOP_LIMIT = 8;

const p75Of = (input: string) => ({ $percentile: { input, p: [0.75], method: "approximate" } });
const firstValue = (v: unknown) => (Array.isArray(v) && typeof v[0] === "number" ? v[0] : null);

const SORTS = { views: "Most viewed", worst: "Slowest first", load: "Slowest load first" } as const;
export type RouteSort = keyof typeof SORTS;
export const SORT_OPTIONS = Object.entries(SORTS) as [RouteSort, string][];

type SearchParams = Record<string, string | string[] | undefined>;

export type PerformanceParams = { filters: Filters; vital: VitalName; sort: RouteSort; route?: string };

export function parsePerformanceParams(params: SearchParams): PerformanceParams {
  const vital = firstParam(params.vital);
  const sort = firstParam(params.sort);
  const route = firstParam(params.route)?.trim().slice(0, 500);
  return {
    filters: parseFilters(params),
    vital: vital && vital in THRESHOLDS ? (vital as VitalName) : "LCP",
    sort: sort && sort in SORTS ? (sort as RouteSort) : "views",
    route: route || undefined,
  };
}

export type VitalSummary = {
  p75: number | null;
  samples: number;
  rating: Rating;
  /** Share of samples rated good, needs improvement and poor (0–1). */
  split: { good: number; warn: number; poor: number };
};

// Each sample is rated with the same thresholds as the p75, rather than
// trusting the rating the browser sent.
const thresholdFor = (index: 0 | 1) => ({
  $switch: {
    branches: VITAL_NAMES.map((n) => ({ case: { $eq: ["$name", n] }, then: THRESHOLDS[n][index] })),
    default: null,
  },
});

export async function vitalSummaries(match: object): Promise<Record<VitalName, VitalSummary>> {
  const s = await getStore();
  const rows = await s.events
    .aggregate<{ _id: VitalName; p75: number[]; samples: number; good: number; poor: number }>([
      { $match: { ...match, type: "vital", name: { $in: VITAL_NAMES } } },
      { $set: { goodMax: thresholdFor(0), poorMin: thresholdFor(1) } },
      {
        $group: {
          _id: "$name",
          p75: p75Of("$value"),
          samples: { $sum: 1 },
          good: { $sum: { $cond: [{ $lte: ["$value", "$goodMax"] }, 1, 0] } },
          poor: { $sum: { $cond: [{ $gt: ["$value", "$poorMin"] }, 1, 0] } },
        },
      },
    ])
    .toArray();
  return Object.fromEntries(
    VITAL_NAMES.map((name) => {
      const row = rows.find((r) => r._id === name);
      const p75 = firstValue(row?.p75);
      const samples = row?.samples ?? 0;
      const good = samples ? row!.good / samples : 0;
      const poor = samples ? row!.poor / samples : 0;
      const warn = samples ? Math.max(0, 1 - good - poor) : 0;
      return [name, { p75, samples, rating: rate(name, p75), split: { good, warn, poor } }];
    }),
  ) as Record<VitalName, VitalSummary>;
}

/** p75 of one vital per chart bucket; buckets without samples are 0. */
async function vitalTrend(match: object, filters: Filters, vital: VitalName) {
  const s = await getStore();
  const rows = await s.events
    .aggregate<{ _id: Date; p75: number[] }>([
      { $match: { ...match, type: "vital", name: vital } },
      { $group: { _id: bucketStart(filters), p75: p75Of("$value") } },
    ])
    .toArray();
  return fillBuckets(
    filters,
    rows.map((r) => ({ _id: r._id, count: firstValue(r.p75) ?? 0 })),
  );
}

export type SlowFile = {
  name: string;
  kind: string;
  /** Page views on which the file was slow or large. */
  count: number;
  p75: number | null;
  /** Largest size seen; 0 when the file's server does not share sizes. */
  bytes: number;
  /** Share of those loads that blocked rendering (Chromium only). */
  blocking: number;
};

/** Images, stylesheets, scripts and fonts the browser script reported as slow or large, slowest first. */
export async function slowFiles(match: object, limit: number): Promise<SlowFile[]> {
  const s = await getStore();
  const rows = await s.events
    .aggregate<{ _id: string; kind: string; count: number; p75: number[]; bytes: number | null; blocking: number }>([
      { $match: { ...match, type: "resource" } },
      {
        $group: {
          _id: "$name",
          kind: { $first: "$data.kind" },
          count: { $sum: 1 },
          p75: p75Of("$durationMs"),
          bytes: { $max: "$value" },
          blocking: { $sum: { $cond: [{ $eq: ["$data.blocking", true] }, 1, 0] } },
        },
      },
      { $sort: { count: -1 } },
      { $limit: 200 },
    ])
    .toArray();
  return rows
    .map((r) => ({
      name: r._id,
      kind: r.kind ?? "other",
      count: r.count,
      p75: firstValue(r.p75),
      bytes: r.bytes ?? 0,
      blocking: r.count ? r.blocking / r.count : 0,
    }))
    .sort((a, b) => (b.p75 ?? 0) - (a.p75 ?? 0))
    .slice(0, limit);
}

/** Full page load time (end of the load event), p75 over the range. */
export type PageLoad = { p75: number | null; domContentLoaded: number | null; samples: number };

export type RouteRow = {
  route: string;
  views: number;
  vitals: Partial<Record<VitalName, { p75: number; samples: number; rating: Rating }>>;
  load?: PageLoad;
};

/** Page load time p75 (and DOMContentLoaded p75), grouped by route or over everything. */
async function pageLoads(match: object, byRoute: boolean) {
  const s = await getStore();
  return s.events
    .aggregate<{ _id: string | null; p75: number[]; dcl: number[]; samples: number }>([
      { $match: { ...match, type: "pageload" } },
      {
        $group: {
          _id: byRoute ? "$route" : null,
          p75: p75Of("$durationMs"),
          dcl: p75Of("$data.domContentLoaded"),
          samples: { $sum: 1 },
        },
      },
    ])
    .toArray();
}

const toPageLoad = (r: { p75: number[]; dcl: number[]; samples: number } | undefined): PageLoad => ({
  p75: firstValue(r?.p75),
  domContentLoaded: firstValue(r?.dcl),
  samples: r?.samples ?? 0,
});

/** Main-thread long tasks: count, blocking time (each task's time over 50 ms, added up) and p75 length. */
async function longTasks(match: object) {
  const s = await getStore();
  return s.events
    .aggregate<{ count: number; blockingMs: number; p75: number[] }>([
      { $match: { ...match, type: "longtask" } },
      {
        $group: {
          _id: null,
          count: { $sum: 1 },
          blockingMs: { $sum: { $max: [0, { $subtract: [{ $ifNull: ["$durationMs", 0] }, 50] }] } },
          p75: p75Of("$durationMs"),
        },
      },
    ])
    .toArray();
}

const toLongTasks = (r: { count: number; blockingMs: number; p75: number[] } | undefined) => ({
  count: r?.count ?? 0,
  blockingMs: Math.round(r?.blockingMs ?? 0),
  p75: firstValue(r?.p75),
});

export async function getPerformance(p: PerformanceParams) {
  const s = await getStore();
  const match = matchFilters(p.filters);
  const [summary, trend, vitalRows, viewRows, loadRows, loadTotal, breakdown, longTaskRows] = await Promise.all([
    vitalSummaries(match),
    vitalTrend(match, p.filters, p.vital),
    s.events
      .aggregate<{ _id: { route: string | null; name: VitalName }; p75: number[]; samples: number }>([
        { $match: { ...match, type: "vital", name: { $in: VITAL_NAMES } } },
        { $group: { _id: { route: "$route", name: "$name" }, p75: p75Of("$value"), samples: { $sum: 1 } } },
      ])
      .toArray(),
    s.events
      .aggregate<{ _id: string | null; views: number }>([
        { $match: { ...match, type: "pageview" } },
        { $group: { _id: "$route", views: { $sum: 1 } } },
      ])
      .toArray(),
    pageLoads(match, true),
    pageLoads(match, false),
    slowBreakdowns(match),
    longTasks(match),
  ]);

  const routes = new Map<string, RouteRow>();
  const row = (route: string | null) => {
    const key = route ?? "/";
    let r = routes.get(key);
    if (!r) routes.set(key, (r = { route: key, views: 0, vitals: {} }));
    return r;
  };
  for (const v of viewRows) row(v._id).views += v.views;
  for (const v of vitalRows) {
    const p75 = firstValue(v.p75);
    if (p75 !== null) row(v._id.route).vitals[v._id.name] = { p75, samples: v.samples, rating: rate(v._id.name, p75) };
  }
  for (const l of loadRows) row(l._id).load = toPageLoad(l);

  const list = [...routes.values()].sort((a, b) =>
    p.sort === "worst"
      ? (b.vitals[p.vital]?.p75 ?? -1) - (a.vitals[p.vital]?.p75 ?? -1) || b.views - a.views
      : p.sort === "load"
        ? (b.load?.p75 ?? -1) - (a.load?.p75 ?? -1) || b.views - a.views
        : b.views - a.views,
  );
  return {
    summary,
    trend,
    breakdown,
    longTasks: toLongTasks(longTaskRows[0]),
    load: toPageLoad(loadTotal[0]),
    routes: list.slice(0, ROUTE_LIMIT),
    totalRoutes: list.length,
  };
}

export type Performance = Awaited<ReturnType<typeof getPerformance>>;

// What made slow samples slow, from web-vitals attribution: the median of
// each part (server response, image load, input delay, …) over the samples
// rated worse than good, and the element most often involved. Only slow
// samples count, so a few fast visits do not hide the cause.
const median = (input: string) => ({ $percentile: { input, p: [0.5], method: "approximate" } });
const at = (field: string) => `$data.attribution.${field}`;

const PART_FIELDS = {
  LCP: ["timeToFirstByte", "resourceLoadDelay", "resourceLoadDuration", "elementRenderDelay"],
  FCP: ["timeToFirstByte", "firstByteToFCP"],
  TTFB: ["waitingDuration", "cacheDuration", "dnsDuration", "connectionDuration", "requestDuration"],
  INP: ["inputDelay", "processingDuration", "presentationDelay"],
} as const satisfies Partial<Record<VitalName, readonly string[]>>;

/** The most common value of a field among slow samples, as `{ _id, n }`. */
const topOf = (name: VitalName, field: unknown) => [
  { $match: { name } },
  { $group: { _id: field, n: { $sum: 1 } } },
  { $match: { _id: { $type: "string", $ne: "" } } },
  { $sort: { n: -1, _id: 1 } },
  { $limit: 1 },
];

/** Parts are medians in ms; `target` is the element, `url` the LCP image, `loadState` when it happened. */
export type SlowBreakdown = { slow: number; parts: Record<string, number>; target?: string; url?: string; loadState?: string };

export async function slowBreakdowns(match: object): Promise<Partial<Record<VitalName, SlowBreakdown>>> {
  const s = await getStore();
  type Top = { _id: string; n: number }[];
  const parts = (name: VitalName, fields: readonly string[]) => [
    { $match: { name } },
    { $group: { _id: null, slow: { $sum: 1 }, ...Object.fromEntries(fields.map((f) => [f, median(at(f))])) } },
  ];
  const [row] = await s.events
    .aggregate<Record<string, Record<string, unknown>[]>>([
      { $match: { ...match, type: "vital", name: { $in: VITAL_NAMES } } },
      { $set: { goodMax: thresholdFor(0) } },
      { $match: { $expr: { $gt: ["$value", "$goodMax"] } } },
      {
        $facet: {
          ...Object.fromEntries(Object.entries(PART_FIELDS).map(([name, fields]) => [name, parts(name as VitalName, fields)])),
          CLS: [{ $match: { name: "CLS" } }, { $group: { _id: null, slow: { $sum: 1 } } }],
          lcpTarget: topOf("LCP", { $ifNull: [at("target"), at("element")] }),
          lcpUrl: topOf("LCP", at("url")),
          inpTarget: topOf("INP", at("interactionTarget")),
          inpLoad: topOf("INP", at("loadState")),
          clsTarget: topOf("CLS", at("largestShiftTarget")),
          clsLoad: topOf("CLS", at("loadState")),
        },
      },
    ])
    .toArray();
  if (!row) return {};
  const top = (key: string) => (row[key] as Top | undefined)?.[0]?._id;
  const out: Partial<Record<VitalName, SlowBreakdown>> = {};
  for (const name of VITAL_NAMES) {
    const g = row[name]?.[0];
    if (!g) continue;
    const fields: readonly string[] = name in PART_FIELDS ? PART_FIELDS[name as keyof typeof PART_FIELDS] : [];
    const values: Record<string, number> = {};
    for (const f of fields) {
      const v = firstValue(g[f]);
      if (v !== null) values[f] = Math.max(0, v);
    }
    out[name] = { slow: Number(g.slow) || 0, parts: values };
  }
  if (out.LCP) Object.assign(out.LCP, { target: top("lcpTarget"), url: top("lcpUrl") });
  if (out.INP) Object.assign(out.INP, { target: top("inpTarget"), loadState: top("inpLoad") });
  if (out.CLS) Object.assign(out.CLS, { target: top("clsTarget"), loadState: top("clsLoad") });
  return out;
}

// The element each vital points at, from web-vitals attribution: the LCP
// element, the element of the slowest interaction, the element that shifted.
const TARGET_FIELD: Partial<Record<VitalName, string[]>> = {
  LCP: ["$data.attribution.target", "$data.attribution.element"],
  INP: ["$data.attribution.interactionTarget"],
  CLS: ["$data.attribution.largestShiftTarget"],
};

export async function getRoutePerformance(p: PerformanceParams & { route: string }) {
  const s = await getStore();
  // Events without a route are listed under "/".
  const match = {
    ...matchFilters(p.filters),
    ...(p.route === "/" ? { $or: [{ route: "/" }, { route: { $exists: false } }] } : { route: p.route }),
  };
  const [summary, trend, views, viewChart, longTaskRows, targetRows, networkRows, files, loadRows, breakdown] = await Promise.all([
    vitalSummaries(match),
    vitalTrend(match, p.filters, p.vital),
    s.events.countDocuments({ ...match, type: "pageview" }),
    s.events
      .aggregate<{ _id: Date; count: number }>([
        { $match: { ...match, type: "pageview" } },
        { $group: { _id: bucketStart(p.filters), count: { $sum: 1 } } },
      ])
      .toArray(),
    longTasks(match),
    Promise.all(
      Object.entries(TARGET_FIELD).map(async ([name, fields]) => {
        const target = fields!.reduceRight<unknown>((rest, f) => ({ $ifNull: [f, rest] }), null);
        const rows = await s.events
          .aggregate<{ _id: string; samples: number; p75: number[] }>([
            { $match: { ...match, type: "vital", name } },
            { $group: { _id: target, samples: { $sum: 1 }, p75: p75Of("$value") } },
            { $match: { _id: { $type: "string", $ne: "" } } },
            { $sort: { samples: -1 } },
            { $limit: TOP_LIMIT },
          ])
          .toArray();
        return [name as VitalName, rows.map((r) => ({ target: r._id, samples: r.samples, p75: firstValue(r.p75) ?? 0 }))] as const;
      }),
    ),
    s.events
      .aggregate<{ _id: string | null; calls: number; failures: number; p75: number[] }>([
        { $match: { ...match, type: "network" } },
        {
          $group: {
            _id: "$name",
            calls: { $sum: 1 },
            failures: { $sum: { $cond: [{ $eq: ["$ok", false] }, 1, 0] } },
            p75: p75Of("$durationMs"),
          },
        },
        { $sort: { calls: -1 } },
        { $limit: 50 },
      ])
      .toArray(),
    slowFiles(match, 10),
    pageLoads(match, false),
    slowBreakdowns(match),
  ]);

  return {
    route: p.route,
    files,
    load: toPageLoad(loadRows[0]),
    summary,
    trend,
    views,
    viewChart: fillBuckets(p.filters, viewChart),
    longTasks: toLongTasks(longTaskRows[0]),
    breakdown,
    targets: Object.fromEntries(targetRows) as Partial<Record<VitalName, { target: string; samples: number; p75: number }[]>>,
    // Slowest first among the most-called targets.
    network: networkRows
      .map((r) => ({ name: r._id ?? "—", calls: r.calls, failures: r.failures, p75: firstValue(r.p75) }))
      .sort((a, b) => (b.p75 ?? 0) - (a.p75 ?? 0))
      .slice(0, 10),
  };
}

export type RoutePerformance = Awaited<ReturnType<typeof getRoutePerformance>>;
