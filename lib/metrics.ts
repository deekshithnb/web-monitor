import { getStore } from "./db";
import { deploysBetween, liveAt } from "./deploys";
import { matchFilters, RANGES, type Filters, type RangeKey } from "./filters";
import { VITAL_NAMES, type VitalName } from "./insights";
import { slowFiles } from "./performance";
import { errorTitle } from "./format";

// The Metrics page: every panel is a time series over the same buckets, so
// charts line up and one crosshair position means the same time everywhere.
// Buckets are finer than the other pages' bar charts (60–96 per range).

const STEP_MS: Record<RangeKey, number> = {
  "1h": 60_000,
  "24h": 15 * 60_000,
  "7d": 2 * 3600_000,
  "14d": 4 * 3600_000,
};

const PERCENTILES = [0.5, 0.75, 0.9, 0.95] as const;
const TOP_CALLS = 4;

/** A chart series; `null` marks a bucket without samples (a gap, not zero). */
export type Series = { name: string; values: (number | null)[] };

/** Bucket start in ms; `shiftMs` moves earlier data into the current range. */
const bucketOf = (step: number, shiftMs = 0) => {
  const t = shiftMs ? { $add: [{ $toLong: "$ts" }, shiftMs] } : { $toLong: "$ts" };
  return { $subtract: [t, { $mod: [t, step] }] };
};

export type Metrics = Awaited<ReturnType<typeof getMetrics>>;

export async function getMetrics(filters: Filters) {
  const s = await getStore();
  const step = STEP_MS[filters.range];
  const rangeMs = RANGES[filters.range].ms;
  const match = matchFilters(filters);
  const previous = matchFilters({ ...filters, from: new Date(filters.from.getTime() - rangeMs), to: filters.from });
  const bucket = bucketOf(step);

  const times: number[] = [];
  for (let t = Math.floor(filters.from.getTime() / step) * step; t <= filters.to.getTime(); t += step) times.push(t);
  const index = new Map(times.map((t, i) => [t, i]));
  const empty = (fill: number | null = 0) => times.map(() => fill);
  const series = (name: string, rows: { t: number; v: number | null }[], fill: number | null = 0): Series => {
    const values = empty(fill);
    for (const r of rows) {
      const i = index.get(r.t);
      if (i !== undefined) values[i] = r.v;
    }
    return { name, values };
  };

  const [
    errorRows,
    viewRows,
    previousViewRows,
    sessionRows,
    vitalRows,
    vitalTotals,
    requestRows,
    callNames,
    networkRows,
    issueRows,
    browserRows,
    openIssues,
    files,
  ] = await Promise.all([
    s.errors
      .aggregate<{ _id: { t: number; source: "browser" | "server" }; n: number }>([
        { $match: match },
        { $group: { _id: { t: bucket, source: "$source" }, n: { $sum: 1 } } },
      ])
      .toArray(),
    s.events
      .aggregate<{ _id: number; n: number }>([
        { $match: { ...match, type: "pageview" } },
        { $group: { _id: bucket, n: { $sum: 1 } } },
      ])
      .toArray(),
    s.events
      .aggregate<{ _id: number; n: number }>([
        { $match: { ...previous, type: "pageview" } },
        { $group: { _id: bucketOf(step, rangeMs), n: { $sum: 1 } } },
      ])
      .toArray(),
    // Sessions active in each bucket: anything the browser sent with a session id.
    s.events
      .aggregate<{ _id: number; n: number }>([
        { $match: { ...match, sessionId: { $exists: true } } },
        { $group: { _id: { t: bucket, s: "$sessionId" } } },
        { $group: { _id: "$_id.t", n: { $sum: 1 } } },
      ])
      .toArray(),
    s.events
      .aggregate<{ _id: { t: number; name: VitalName }; p: number[] }>([
        { $match: { ...match, type: "vital", name: { $in: VITAL_NAMES } } },
        {
          $group: {
            _id: { t: bucket, name: "$name" },
            p: { $percentile: { input: "$value", p: [...PERCENTILES], method: "approximate" } },
          },
        },
      ])
      .toArray(),
    s.events
      .aggregate<{ _id: VitalName; p75: number[]; samples: number }>([
        { $match: { ...match, type: "vital", name: { $in: VITAL_NAMES } } },
        {
          $group: {
            _id: "$name",
            p75: { $percentile: { input: "$value", p: [0.75], method: "approximate" } },
            samples: { $sum: 1 },
          },
        },
      ])
      .toArray(),
    // Server requests (one "server" span each) by outcome, and their p75.
    s.spans
      .aggregate<{ _id: number; ok: number; client: number; failed: number; p75: number[] }>([
        { $match: { ...match, kind: "server" } },
        {
          $set: {
            failed: { $or: [{ $eq: ["$ok", false] }, { $gte: ["$httpStatus", 500] }] },
            client: { $and: [{ $gte: ["$httpStatus", 400] }, { $lt: ["$httpStatus", 500] }] },
          },
        },
        {
          $group: {
            _id: bucket,
            failed: { $sum: { $cond: ["$failed", 1, 0] } },
            client: { $sum: { $cond: [{ $and: ["$client", { $not: ["$failed"] }] }, 1, 0] } },
            ok: { $sum: { $cond: [{ $or: ["$failed", "$client"] }, 0, 1] } },
            p75: { $percentile: { input: "$durationMs", p: [0.75], method: "approximate" } },
          },
        },
      ])
      .toArray(),
    s.spans
      .aggregate<{ _id: string; calls: number }>([
        { $match: { ...match, upstream: true } },
        { $group: { _id: "$name", calls: { $sum: 1 } } },
        { $sort: { calls: -1 } },
        { $limit: TOP_CALLS },
      ])
      .toArray(),
    s.events
      .aggregate<{ _id: number; n: number }>([
        { $match: { ...match, type: "network", ok: false } },
        { $group: { _id: bucket, n: { $sum: 1 } } },
      ])
      .toArray(),
    s.errors
      .aggregate<{ _id: { app: string; env: string; fingerprint: string }; n: number; name?: string; message: string }>([
        { $match: match },
        {
          $group: {
            _id: { app: "$app", env: "$env", fingerprint: "$fingerprint" },
            n: { $sum: 1 },
            name: { $last: "$name" },
            message: { $last: "$message" },
          },
        },
        { $sort: { n: -1 } },
        { $limit: 6 },
      ])
      .toArray(),
    s.errors
      .aggregate<{ _id: string | null; n: number }>([
        { $match: { ...match, source: "browser" } },
        { $group: { _id: "$browser", n: { $sum: 1 } } },
        { $sort: { n: -1 } },
        { $limit: 6 },
      ])
      .toArray(),
    s.issues.countDocuments({ status: "open", ...(filters.env !== "all" ? { env: filters.env } : {}) }),
    slowFiles(match, 6),
  ]);

  const callRows = callNames.length
    ? await s.spans
        .aggregate<{ _id: { t: number; name: string }; p75: number[] }>([
          { $match: { ...match, upstream: true, name: { $in: callNames.map((c) => c._id) } } },
          {
            $group: {
              _id: { t: bucket, name: "$name" },
              p75: { $percentile: { input: "$durationMs", p: [0.75], method: "approximate" } },
            },
          },
        ])
        .toArray()
    : [];

  const newIssueRows = await s.issues
    .aggregate<{ _id: number; n: number }>([
      {
        $match: {
          firstSeen: { $gte: filters.from, $lte: filters.to },
          ...(filters.env !== "all" ? { env: filters.env } : {}),
        },
      },
      { $set: { ts: "$firstSeen" } },
      { $group: { _id: bucket, n: { $sum: 1 } } },
    ])
    .toArray();

  const issueDocs = issueRows.length
    ? await s.issues.find({ $or: issueRows.map((r) => r._id) }, { projection: { app: 1, env: 1, fingerprint: 1, title: 1 } }).toArray()
    : [];
  const issueKey = (i: { app: string; env: string; fingerprint: string }) => `${i.app}|${i.env}|${i.fingerprint}`;
  const issueById = new Map(issueDocs.map((i) => [issueKey(i), i]));

  const byName = <T extends { _id: { t: number; name: string } }>(rows: T[], name: string, pick: (r: T) => number | null) =>
    rows.filter((r) => r._id.name === name).map((r) => ({ t: r._id.t, v: pick(r) }));

  const vitals = Object.fromEntries(
    VITAL_NAMES.map((name) => {
      const total = vitalTotals.find((r) => r._id === name);
      return [
        name,
        {
          p75: total?.p75?.[0] ?? null,
          samples: total?.samples ?? 0,
          percentiles: PERCENTILES.map((p, i) =>
            series(`p${Math.round(p * 100)}`, byName(vitalRows, name, (r) => r.p[i] ?? null), null),
          ),
        },
      ];
    }),
  ) as Record<VitalName, { p75: number | null; samples: number; percentiles: Series[] }>;

  const errors = (["browser", "server"] as const).map((source) =>
    series(
      source === "browser" ? "Browser" : "Server",
      errorRows.filter((r) => r._id.source === source).map((r) => ({ t: r._id.t, v: r.n })),
    ),
  );
  const pageViews = series("Page views", viewRows.map((r) => ({ t: r._id, v: r.n })));
  const sum = (x: Series) => x.values.reduce<number>((a, v) => a + (v ?? 0), 0);
  // With a release filter, only that release's deploy is marked.
  const deploys = (await deploysBetween(filters.from, filters.to, filters.env)).filter(
    (d) => filters.release === "all" || d.release === filters.release,
  );

  return {
    times,
    stepMs: step,
    deploys: deploys.map((d) => ({ t: liveAt(d)!.getTime(), app: d.app, env: d.env, release: d.release, commit: d.commit, deployedBy: d.deployedBy })),
    errors,
    traffic: [
      pageViews,
      series("Sessions", sessionRows.map((r) => ({ t: r._id, v: r.n }))),
      series("Page views (previous period)", previousViewRows.map((r) => ({ t: r._id, v: r.n }))),
    ],
    vitals,
    requests: [
      series("OK", requestRows.map((r) => ({ t: r._id, v: r.ok }))),
      series("4xx", requestRows.map((r) => ({ t: r._id, v: r.client }))),
      series("Failed / 5xx", requestRows.map((r) => ({ t: r._id, v: r.failed }))),
    ],
    requestP75: series("Request p75", requestRows.map((r) => ({ t: r._id, v: r.p75[0] ?? null })), null),
    upstream: callNames.map((c) => series(c._id, byName(callRows, c._id, (r) => r.p75[0] ?? null), null)),
    failedNetwork: series("Failed browser requests", networkRows.map((r) => ({ t: r._id, v: r.n }))),
    newIssues: series("New issues", newIssueRows.map((r) => ({ t: r._id, v: r.n }))),
    totals: {
      errors: errors.reduce((a, x) => a + sum(x), 0),
      pageViews: sum(pageViews),
      requests: requestRows.reduce((a, r) => a + r.ok + r.client + r.failed, 0),
      failedRequests: requestRows.reduce((a, r) => a + r.failed, 0),
      openIssues,
    },
    topIssues: issueRows.map((r) => ({
      title: issueById.get(issueKey(r._id))?.title ?? errorTitle(r.name, r.message),
      count: r.n,
      id: issueById.get(issueKey(r._id))?._id.toHexString(),
    })),
    browsers: browserRows.map((r) => ({ name: r._id ?? "Unknown", count: r.n })),
    slowFiles: files,
  };
}
