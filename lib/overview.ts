import { getStore, listFilterOptions } from "./db";
import { matchFilters, type Filters } from "./filters";
import { THRESHOLDS, VITAL_NAMES, type VitalName } from "./insights";
import { releaseIssueFilter } from "./issues";

// The Overview page's data. Aggregations run in MongoDB so the page does not
// load raw events; $percentile needs MongoDB 7.0 or later.

const p75Of = (input: string) => ({ $percentile: { input, p: [0.75], method: "approximate" } });
const firstValue = (v: unknown) => (Array.isArray(v) && typeof v[0] === "number" ? v[0] : null);

export type Overview = Awaited<ReturnType<typeof getOverview>>;

export async function getOverview(filters: Filters) {
  const s = await getStore();
  const match = matchFilters(filters);

  const [
    vitalRows,
    pageViews,
    longTaskRows,
    failedNetworkCount,
    errorRows,
    recentErrors,
    upstreamRows,
    recentFailedSpans,
    pageRows,
    errorRouteRows,
    recentFailedNetwork,
    latestCls,
    latestLcp,
    filterOptions,
    storage,
  ] = await Promise.all([
    s.events
      .aggregate<{ _id: VitalName; p75: number[]; samples: number }>([
        { $match: { ...match, type: "vital", name: { $in: VITAL_NAMES } } },
        { $group: { _id: "$name", p75: p75Of("$value"), samples: { $sum: 1 } } },
      ])
      .toArray(),
    s.events.countDocuments({ ...match, type: "pageview" }),
    s.events
      .aggregate<{ count: number; blockingMs: number }>([
        { $match: { ...match, type: "longtask" } },
        {
          $group: {
            _id: null,
            count: { $sum: 1 },
            blockingMs: { $sum: { $max: [0, { $subtract: [{ $ifNull: ["$durationMs", 0] }, 50] }] } },
          },
        },
      ])
      .toArray(),
    s.events.countDocuments({ ...match, type: "network", ok: false }),
    s.errors
      .aggregate<{ _id: "browser" | "server"; count: number }>([
        { $match: match },
        { $group: { _id: "$source", count: { $sum: 1 } } },
      ])
      .toArray(),
    s.errors.find(match, { projection: { _id: 0, data: 0 } }).sort({ ts: -1 }).limit(10).toArray(),
    s.spans
      .aggregate<{ _id: string; calls: number; failures: number; p75: number[] }>([
        // Calls to other services only, not request or framework spans.
        { $match: { ...match, upstream: true } },
        {
          $group: {
            _id: "$name",
            calls: { $sum: 1 },
            failures: { $sum: { $cond: ["$ok", 0, 1] } },
            p75: p75Of("$durationMs"),
          },
        },
        { $sort: { calls: -1 } },
        { $limit: 50 },
      ])
      .toArray(),
    s.spans.find({ ...match, upstream: true, ok: false }, { projection: { _id: 0 } }).sort({ ts: -1 }).limit(10).toArray(),
    s.events
      .aggregate<{ _id: string; hits: number }>([
        { $match: { ...match, type: "pageview" } },
        { $group: { _id: "$route", hits: { $sum: 1 } } },
        { $sort: { hits: -1 } },
        { $limit: 10 },
      ])
      .toArray(),
    s.errors
      .aggregate<{ _id: string; errors: number }>([
        { $match: match },
        { $group: { _id: "$route", errors: { $sum: 1 } } },
        { $sort: { errors: -1 } },
        { $limit: 50 },
      ])
      .toArray(),
    s.events
      .find({ ...match, type: "network", ok: false }, { projection: { _id: 0 } })
      .sort({ ts: -1 })
      .limit(10)
      .toArray(),
    s.events.findOne({ ...match, type: "vital", name: "CLS" }, { sort: { ts: -1 } }),
    s.events.findOne({ ...match, type: "vital", name: "LCP" }, { sort: { ts: -1 } }),
    listFilterOptions(),
    getStorage(),
  ]);

  // Server requests, from traced apps: one "server" span per request.
  const [requestRow] = await s.spans
    .aggregate<{ count: number; failed: number; p75: number[] }>([
      { $match: { ...match, kind: "server" } },
      {
        $group: {
          _id: null,
          count: { $sum: 1 },
          failed: { $sum: { $cond: [{ $or: [{ $eq: ["$ok", false] }, { $gte: ["$httpStatus", 500] }] }, 1, 0] } },
          p75: p75Of("$durationMs"),
        },
      },
    ])
    .toArray();

  const issueMatch = { ...(filters.env !== "all" ? { env: filters.env } : {}), ...(await releaseIssueFilter(filters)) };
  const [newIssues, openIssues, linkedIssues] = await Promise.all([
    s.issues.countDocuments({ ...issueMatch, firstSeen: { $gte: filters.from, $lte: filters.to } }),
    s.issues.countDocuments({ ...issueMatch, status: "open", lastSeen: { $gte: filters.from, $lte: filters.to } }),
    s.issues
      .find(
        { fingerprint: { $in: recentErrors.map((e) => e.fingerprint) } },
        { projection: { app: 1, env: 1, fingerprint: 1 } },
      )
      .toArray(),
  ]);
  const issueKey = (i: { app: string; env: string; fingerprint: string }) => `${i.app}|${i.env}|${i.fingerprint}`;
  const issueIds = new Map(linkedIssues.map((i) => [issueKey(i), i._id.toHexString()]));

  const vitals = Object.fromEntries(
    VITAL_NAMES.map((name) => {
      const row = vitalRows.find((r) => r._id === name);
      const p75 = firstValue(row?.p75);
      return [name, { p75, samples: row?.samples ?? 0, rating: rate(name, p75) }];
    }),
  ) as Record<VitalName, { p75: number | null; samples: number; rating: Rating }>;

  const errorsBySource = { browser: 0, server: 0 };
  for (const row of errorRows) errorsBySource[row._id] = row.count;

  const errorsByRoute = new Map(errorRouteRows.map((r) => [r._id, r.errors]));
  const topPages = pageRows.map((r) => ({ route: r._id ?? "/", hits: r.hits, errors: errorsByRoute.get(r._id) ?? 0 }));

  const upstream = upstreamRows
    .map((r) => ({ name: r._id, calls: r.calls, failures: r.failures, p75: Math.round(firstValue(r.p75) ?? 0) }))
    .sort((a, b) => b.p75 - a.p75)
    .slice(0, 10);

  return {
    vitals,
    pageViews,
    longTasks: longTaskRows[0]?.count ?? 0,
    blockingMs: Math.round(longTaskRows[0]?.blockingMs ?? 0),
    failedNetworkCount,
    errorsBySource,
    newIssues,
    openIssues,
    recentErrors: recentErrors.map((e) => ({ ...e, issueId: issueIds.get(issueKey(e)) })),
    upstream,
    upstreamFailures: upstreamRows.reduce((sum, r) => sum + r.failures, 0),
    requests: {
      count: requestRow?.count ?? 0,
      failed: requestRow?.failed ?? 0,
      p75: firstValue(requestRow?.p75),
    },
    recentFailedSpans,
    topPages,
    recentFailedNetwork,
    attribution: {
      cls: (latestCls?.data?.attribution as { largestShiftTarget?: string } | undefined)?.largestShiftTarget,
      lcp: (latestLcp?.data?.attribution as { target?: string; element?: string } | undefined)?.target ??
        (latestLcp?.data?.attribution as { element?: string } | undefined)?.element,
    },
    filterOptions,
    storage,
  };
}

export type Rating = "good" | "warn" | "poor" | "no-data";

export function rate(name: VitalName, value: number | null): Rating {
  if (value === null) return "no-data";
  const [good, poor] = THRESHOLDS[name];
  return value <= good ? "good" : value <= poor ? "warn" : "poor";
}

// Data and indexes together, as the database plan counts them. The average
// per document is what storage estimates need.
async function getStorage() {
  try {
    const s = await getStore();
    const stats = await s.db.stats();
    const bytes = Number(stats.dataSize) + Number(stats.indexSize);
    const documents = Number(stats.objects);
    return {
      bytes,
      dataBytes: Number(stats.dataSize),
      indexBytes: Number(stats.indexSize),
      documents,
      bytesPerDocument: documents ? Math.round(bytes / documents) : null,
    };
  } catch {
    return null;
  }
}
