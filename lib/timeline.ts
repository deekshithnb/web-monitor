import { RANGES, type Filters, type RangeKey } from "./filters";

// Time buckets for the interactive charts (Metrics, Logs, Issues): finer than
// the older bar charts, 60–96 per range, and the same on every page so a
// crosshair position means the same time everywhere.

export const STEP_MS: Record<RangeKey, number> = {
  "1h": 60_000,
  "24h": 15 * 60_000,
  "7d": 2 * 3600_000,
  "14d": 4 * 3600_000,
};

/** A chart series; `null` marks a bucket without samples (a gap, not zero). */
export type Series = { name: string; values: (number | null)[] };

/** Aggregation expression: bucket start in ms; `shiftMs` moves earlier data into the current range. */
export const bucketOf = (step: number, shiftMs = 0) => {
  const t = shiftMs ? { $add: [{ $toLong: "$ts" }, shiftMs] } : { $toLong: "$ts" };
  return { $subtract: [t, { $mod: [t, step] }] };
};

/** The buckets of a range, and a helper that turns aggregation rows into a series over them. */
export function timeline(filters: Filters) {
  const step = STEP_MS[filters.range];
  const times: number[] = [];
  for (let t = Math.floor(filters.from.getTime() / step) * step; t <= filters.to.getTime(); t += step) times.push(t);
  const index = new Map(times.map((t, i) => [t, i]));
  const series = (name: string, rows: { t: number; v: number | null }[], fill: number | null = 0): Series => {
    const values = times.map(() => fill);
    for (const r of rows) {
      const i = index.get(r.t);
      if (i !== undefined) values[i] = r.v;
    }
    return { name, values };
  };
  return { step, times, bucket: bucketOf(step), series, rangeMs: RANGES[filters.range].ms };
}
