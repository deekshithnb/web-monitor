import { deployMarkers } from "./deploys";
import type { Filters } from "./filters";
import { emptyHistogram, featureOff, GRAN_MS, mergeHistograms, quantile, readRollups, DURATION_BOUNDS, type Histogram } from "./rollups";

// Server actions by name (package 2.0+, monitorAction): calls, failures
// (handled ones and thrown errors), durations and the most common failure
// reasons, from rollups.

export type ActionRow = {
  name: string;
  calls: number;
  /** Handled failures (returned `{ error }`) plus thrown errors. */
  failures: number;
  errors: number;
  failureRate: number;
  p50: number | null;
  p95: number | null;
  reasons: { reason: string; count: number }[];
  /** Calls per time bucket, for the trend sparkline. */
  trend: number[];
};

/** Time buckets from the range and bucket size: the charts' x axis. */
export function bucketTimes(from: Date, to: Date, stepMs: number) {
  const times: number[] = [];
  for (let t = Math.floor(from.getTime() / stepMs) * stepMs; t <= to.getTime(); t += stepMs) times.push(t);
  return times;
}

export async function getActions(filters: Filters) {
  if (featureOff("action")) return { off: true as const };
  const [{ gran, docs }, markers] = await Promise.all([readRollups("action", filters), deployMarkers(filters)]);
  const stepMs = GRAN_MS[gran];
  const times = bucketTimes(filters.from, filters.to, stepMs);
  const index = new Map(times.map((t, i) => [t, i]));
  type Acc = { calls: number; fail: number; err: number; dur: Histogram; reasons: Record<string, number>; trend: number[]; failTrend: number[] };
  const byName = new Map<string, Acc>();
  for (const d of docs) {
    let a = byName.get(d.name);
    if (!a) {
      a = { calls: 0, fail: 0, err: 0, dur: emptyHistogram(), reasons: {}, trend: times.map(() => 0), failTrend: times.map(() => 0) };
      byName.set(d.name, a);
    }
    const fail = Number(d.fail ?? 0);
    const err = Number(d.err ?? 0);
    a.calls += d.n;
    a.fail += fail;
    a.err += err;
    mergeHistograms(a.dur, d.dur as Histogram | undefined);
    for (const [r, n] of Object.entries((d.reasons ?? {}) as Record<string, number>)) a.reasons[r] = (a.reasons[r] ?? 0) + n;
    const i = index.get(d.t.getTime());
    if (i !== undefined) {
      a.trend[i] += d.n;
      a.failTrend[i] += fail + err;
    }
  }
  const rows: ActionRow[] = [...byName.entries()]
    .map(([name, a]) => ({
      name,
      calls: a.calls,
      failures: a.fail + a.err,
      errors: a.err,
      failureRate: a.calls ? (a.fail + a.err) / a.calls : 0,
      p50: quantile(a.dur, 0.5, DURATION_BOUNDS),
      p95: quantile(a.dur, 0.95, DURATION_BOUNDS),
      reasons: Object.entries(a.reasons)
        .sort((x, y) => y[1] - x[1])
        .slice(0, 3)
        .map(([reason, count]) => ({ reason, count })),
      trend: a.trend,
    }))
    .sort((x, y) => y.calls - x.calls);
  const totals = rows.reduce((t, r) => ({ calls: t.calls + r.calls, failures: t.failures + r.failures }), { calls: 0, failures: 0 });
  const failureSeries = times.map((_, i) => {
    let calls = 0;
    let failed = 0;
    for (const a of byName.values()) {
      calls += a.trend[i];
      failed += a.failTrend[i];
    }
    return calls ? Math.round((failed / calls) * 1000) / 10 : null;
  });
  return {
    off: false as const,
    rows,
    totals: { ...totals, failureRate: totals.calls ? totals.failures / totals.calls : 0 },
    chart: { times, stepMs, calls: times.map((_, i) => rows.reduce((a, r) => a + r.trend[i], 0)), failurePercent: failureSeries, markers },
  };
}

export type Actions = Awaited<ReturnType<typeof getActions>>;
