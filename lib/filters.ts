// Dashboard filters, kept in the URL so views can be shared and reloaded.

// `bucketMs` is the bar width of time charts for the range.
export const RANGES = {
  "1h": { label: "Last hour", ms: 3600_000, bucketMs: 5 * 60_000 },
  "24h": { label: "Last 24 hours", ms: 86400_000, bucketMs: 3600_000 },
  "7d": { label: "Last 7 days", ms: 7 * 86400_000, bucketMs: 6 * 3600_000 },
  "14d": { label: "Last 14 days", ms: 14 * 86400_000, bucketMs: 86400_000 },
} as const;

export type RangeKey = keyof typeof RANGES;

/** `env` and `release` are "all" when not filtered. */
export type Filters = { range: RangeKey; env: string; release: string; from: Date; to: Date };

type SearchParams = Record<string, string | string[] | undefined>;

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export function parseFilters(params: SearchParams): Filters {
  const rangeParam = first(params.range);
  const range: RangeKey = rangeParam && rangeParam in RANGES ? (rangeParam as RangeKey) : "24h";
  const to = new Date();
  return {
    range,
    env: first(params.env) || "all",
    release: first(params.release)?.slice(0, 100) || "all",
    from: new Date(to.getTime() - RANGES[range].ms),
    to,
  };
}

export const firstParam = first;

/** Aggregation expression: the start of the chart bucket that holds `ts`. */
export function bucketStart({ range }: Filters) {
  const step = RANGES[range].bucketMs;
  return { $toDate: { $subtract: [{ $toLong: "$ts" }, { $mod: [{ $toLong: "$ts" }, step] }] } };
}

/** Every bucket in the range, including empty ones, so charts have no gaps. */
export function fillBuckets(filters: Filters, rows: { _id: Date; count: number }[]) {
  const step = RANGES[filters.range].bucketMs;
  const counts = new Map(rows.map((r) => [r._id.getTime(), r.count]));
  const buckets: { start: Date; count: number }[] = [];
  const first = Math.floor(filters.from.getTime() / step) * step;
  for (let t = first; t <= filters.to.getTime(); t += step) {
    buckets.push({ start: new Date(t), count: counts.get(t) ?? 0 });
  }
  return buckets;
}

/** MongoDB filter for the selected time range, environment and release. */
export function matchFilters({ env, release, from, to }: Filters) {
  return {
    ts: { $gte: from, $lte: to },
    ...(env !== "all" ? { env } : {}),
    ...(release !== "all" ? { release } : {}),
  };
}

/** The filters as URL parameters, defaults left out, for links that keep them. */
export function filterParams({ range, env, release }: Filters) {
  const params = new URLSearchParams();
  if (range !== "24h") params.set("range", range);
  if (env !== "all") params.set("env", env);
  if (release !== "all") params.set("release", release);
  return params;
}
