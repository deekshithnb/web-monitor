import { getStore } from "./db";
import { deployMarkers } from "./deploys";
import { firstParam, matchFilters, parseFilters, type Filters } from "./filters";
import { featureOff, GRAN_MS, readRollups } from "./rollups";
import { bucketTimes } from "./server-actions";
import type { RollupDoc } from "./types";

// Business events (package 2.0+, track()): counts per event over time, sums
// for number properties (order totals), the most common values of string
// properties, the conversion rate between two chosen events, and errors and
// deploys on the same time axis. From rollups.

type SearchParams = Record<string, string | string[] | undefined>;

export type EventParams = { filters: Filters; from?: string; to?: string };

const EVENT_NAME = /^[a-z][a-z0-9_]{1,47}$/;

export function parseEventParams(params: SearchParams): EventParams {
  const pick = (v: string | undefined) => (v && EVENT_NAME.test(v) ? v : undefined);
  return { filters: parseFilters(params), from: pick(firstParam(params.from)), to: pick(firstParam(params.to)) };
}

export type NumberProp = { name: string; sum: number; avg: number; min: number; max: number; count: number };
export type CategoryProp = { name: string; values: { value: string; count: number }[] };

export type EventRow = {
  name: string;
  count: number;
  previous: number;
  trend: number[];
  numbers: NumberProp[];
  categories: CategoryProp[];
};

function propsOf(docs: RollupDoc[]) {
  const nums = new Map<string, { s: number; c: number; mn: number; mx: number }>();
  const cats = new Map<string, Record<string, number>>();
  for (const d of docs) {
    for (const [prop, p] of Object.entries((d.props ?? {}) as Record<string, { s?: number; c?: number; mn?: number; mx?: number; v?: Record<string, number> }>)) {
      if (typeof p.s === "number") {
        const a = nums.get(prop) ?? { s: 0, c: 0, mn: Infinity, mx: -Infinity };
        a.s += p.s;
        a.c += p.c ?? 0;
        a.mn = Math.min(a.mn, p.mn ?? p.s);
        a.mx = Math.max(a.mx, p.mx ?? p.s);
        nums.set(prop, a);
      }
      if (p.v) {
        const a = cats.get(prop) ?? {};
        for (const [v, n] of Object.entries(p.v)) a[v] = (a[v] ?? 0) + n;
        cats.set(prop, a);
      }
    }
  }
  return {
    numbers: [...nums.entries()].map(([name, a]) => ({ name, sum: a.s, avg: a.c ? a.s / a.c : 0, min: a.mn, max: a.mx, count: a.c })),
    categories: [...cats.entries()].map(([name, values]) => ({
      name,
      values: Object.entries(values)
        .sort((x, y) => y[1] - x[1])
        .slice(0, 5)
        .map(([value, count]) => ({ value, count })),
    })),
  };
}

export async function getEvents(p: EventParams) {
  if (featureOff("event")) return { off: true as const };
  const { filters } = p;
  const length = filters.to.getTime() - filters.from.getTime();
  const previousRange = { ...filters, from: new Date(filters.from.getTime() - length), to: filters.from };
  const s = await getStore();
  const [{ gran, docs }, previous, markers] = await Promise.all([
    readRollups("event", filters),
    readRollups("event", previousRange),
    deployMarkers(filters),
  ]);
  const stepMs = GRAN_MS[gran];
  const times = bucketTimes(filters.from, filters.to, stepMs);
  const index = new Map(times.map((t, i) => [t, i]));

  const groups = new Map<string, RollupDoc[]>();
  for (const d of docs) groups.set(d.name, [...(groups.get(d.name) ?? []), d]);
  const previousCounts = new Map<string, number>();
  for (const d of previous.docs) previousCounts.set(d.name, (previousCounts.get(d.name) ?? 0) + d.n);

  const rows: EventRow[] = [...groups.entries()]
    .map(([name, list]) => {
      const trend = times.map(() => 0);
      for (const d of list) {
        const i = index.get(d.t.getTime());
        if (i !== undefined) trend[i] += d.n;
      }
      return { name, count: list.reduce((a, d) => a + d.n, 0), previous: previousCounts.get(name) ?? 0, trend, ...propsOf(list) };
    })
    .sort((a, b) => b.count - a.count);

  // Conversion between two chosen events, per bucket and overall.
  const fromRow = p.from ? rows.find((r) => r.name === p.from) : undefined;
  const toRow = p.to ? rows.find((r) => r.name === p.to) : undefined;
  const conversion =
    p.from && p.to
      ? {
          from: p.from,
          to: p.to,
          rate: fromRow?.count ? (toRow?.count ?? 0) / fromRow.count : null,
          series: times.map((_, i) => (fromRow?.trend[i] ? Math.round(((toRow?.trend[i] ?? 0) / fromRow.trend[i]) * 1000) / 10 : null)),
        }
      : null;

  // Errors on the same buckets, to see whether a drop lines up with a problem.
  const errorRows = await s.errors
    .aggregate<{ _id: number; n: number }>([
      { $match: matchFilters({ ...filters, release: "all" }) },
      { $group: { _id: { $subtract: [{ $toLong: "$ts" }, { $mod: [{ $toLong: "$ts" }, stepMs] }] }, n: { $sum: 1 } } },
    ])
    .toArray();
  const errors = times.map(() => 0);
  for (const r of errorRows) {
    const i = index.get(r._id);
    if (i !== undefined) errors[i] = r.n;
  }

  return { off: false as const, rows, conversion, chart: { times, stepMs, errors, markers } };
}

export type Events = Awaited<ReturnType<typeof getEvents>>;
