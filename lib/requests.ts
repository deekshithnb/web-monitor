import type { Filter } from "mongodb";
import { getStore } from "./db";
import { cacheAdvice, cacheCounts, CACHE_REASON_ATTR, CACHE_STATUS_ATTR, type CacheStatus } from "./fetch-cache";
import { bucketStart, fillBuckets, firstParam, matchFilters, parseFilters, type Filters } from "./filters";
import { FAILED } from "./traces";
import type { SpanDoc } from "./types";

// Calls the site makes to other services (Magento, Adobe GraphQL, …): spans
// marked `upstream`, grouped by their name ("Magento: getCart").

const CALL_LIMIT = 100;
const SAMPLE_LIMIT = 20;

const SORTS = { calls: "Most calls", slowest: "Slowest (p95)", failing: "Highest failure rate" } as const;
export type CallSort = keyof typeof SORTS;
export const SORT_OPTIONS = Object.entries(SORTS) as [CallSort, string][];

type SearchParams = Record<string, string | string[] | undefined>;

export type RequestParams = { filters: Filters; q: string; sort: CallSort; name?: string };

export function parseRequestParams(params: SearchParams): RequestParams {
  const sort = firstParam(params.sort);
  const name = firstParam(params.name)?.slice(0, 200);
  return {
    filters: parseFilters(params),
    q: (firstParam(params.q) ?? "").trim().slice(0, 200),
    sort: sort && sort in SORTS ? (sort as CallSort) : "calls",
    name: name || undefined,
  };
}

/** Link to the Requests list, keeping the filters. */
export function requestsHref(p: RequestParams) {
  return linkWith("/requests", p, {});
}

/** Link to one call's page, keeping the filters. */
export function callHref(p: RequestParams, name: string) {
  return linkWith("/requests/call", p, { name });
}

function linkWith(path: string, p: RequestParams, extra: Record<string, string>) {
  const values: Record<string, string> = {
    range: p.filters.range,
    env: p.filters.env,
    release: p.filters.release,
    sort: p.sort,
    q: p.q,
    ...extra,
  };
  const defaults: Record<string, string> = { range: "24h", env: "all", release: "all", sort: "calls", q: "" };
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(values)) if (v && v !== defaults[k]) params.set(k, v);
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

const percentiles = (input: string) => ({ $percentile: { input, p: [0.5, 0.75, 0.95], method: "approximate" } });
const at = (v: unknown, i: number) => (Array.isArray(v) && typeof v[i] === "number" ? v[i] : null);
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Failed: the span says so, or the service answered with a 5xx.
const failedExpr = { $or: [{ $eq: ["$ok", false] }, { $gte: ["$httpStatus", 500] }] };
// Attribute names such as "server.address" contain dots, which field paths
// cannot address; $getField reads them as plain keys.
const attr = (field: string) => ({ $getField: { field, input: "$attrs" } });
// Which service was called: OpenTelemetry's server.address, the host of a
// Next.js fetch span, or the host the older server-span format sends.
const hostExpr = { $ifNull: [attr("server.address"), attr("net.peer.name"), "$attrs.host"] };

const cacheStatusIs = (status: string) => ({ $sum: { $cond: [{ $eq: [attr(CACHE_STATUS_ATTR), status] }, 1, 0] } });

const statsGroup = {
  calls: { $sum: 1 },
  failures: { $sum: { $cond: [failedExpr, 1, 0] } },
  cacheHit: cacheStatusIs("hit"),
  cacheMiss: cacheStatusIs("miss"),
  cacheSkip: cacheStatusIs("skip"),
  pct: percentiles("$durationMs"),
  maxMs: { $max: "$durationMs" },
  lastSeen: { $max: "$ts" },
};

type StatsRow = { calls: number; failures: number; pct: number[]; maxMs: number; lastSeen: Date; cacheHit: number; cacheMiss: number; cacheSkip: number };

function toStats(r: StatsRow | undefined) {
  return {
    calls: r?.calls ?? 0,
    failures: r?.failures ?? 0,
    failureRate: r?.calls ? r.failures / r.calls : 0,
    p50: at(r?.pct, 0),
    p75: at(r?.pct, 1),
    p95: at(r?.pct, 2),
    maxMs: r?.maxMs ?? null,
    lastSeen: r?.lastSeen ?? null,
    cache: cacheCounts(r?.cacheHit, r?.cacheMiss, r?.cacheSkip),
  };
}

export type CallStats = ReturnType<typeof toStats>;

const upstreamMatch = (filters: Filters): Filter<SpanDoc> => ({ ...matchFilters(filters), upstream: true });

export async function listCalls(p: RequestParams) {
  const s = await getStore();
  const match: Filter<SpanDoc> = {
    ...upstreamMatch(p.filters),
    ...(p.q ? { name: { $regex: escapeRegex(p.q), $options: "i" } } : {}),
  };
  const [rows, totalRows, chart] = await Promise.all([
    s.spans
      .aggregate<StatsRow & { _id: string; host: string | null }>([
        { $match: match },
        { $group: { _id: "$name", host: { $first: hostExpr }, ...statsGroup } },
      ])
      .toArray(),
    s.spans.aggregate<StatsRow>([{ $match: match }, { $group: { _id: null, ...statsGroup } }]).toArray(),
    s.spans
      .aggregate<{ _id: Date; count: number }>([
        { $match: match },
        { $group: { _id: bucketStart(p.filters), count: { $sum: 1 } } },
      ])
      .toArray(),
  ]);

  const calls = rows.map((r) => ({ name: r._id, host: r.host ?? undefined, ...toStats(r) }));
  const key: Record<CallSort, (c: (typeof calls)[number]) => number> = {
    calls: (c) => c.calls,
    slowest: (c) => c.p95 ?? 0,
    failing: (c) => c.failureRate,
  };
  calls.sort((a, b) => key[p.sort](b) - key[p.sort](a) || b.calls - a.calls);
  return {
    total: toStats(totalRows[0]),
    calls: calls.slice(0, CALL_LIMIT),
    names: calls.length,
    chart: fillBuckets(p.filters, chart),
  };
}

export type CallList = Awaited<ReturnType<typeof listCalls>>;

export async function getCall(p: RequestParams & { name: string }) {
  const s = await getStore();
  const match: Filter<SpanDoc> = { ...upstreamMatch(p.filters), name: p.name };
  const [statRows, chart, p95Chart, reasons, slowest, failures, cacheRows] = await Promise.all([
    s.spans
      .aggregate<StatsRow & { host: string | null }>([
        { $match: match },
        { $group: { _id: null, host: { $first: hostExpr }, ...statsGroup } },
      ])
      .toArray(),
    s.spans
      .aggregate<{ _id: Date; count: number }>([
        { $match: match },
        { $group: { _id: bucketStart(p.filters), count: { $sum: 1 } } },
      ])
      .toArray(),
    s.spans
      .aggregate<{ _id: Date; pct: number[] }>([
        { $match: match },
        { $group: { _id: bucketStart(p.filters), pct: { $percentile: { input: "$durationMs", p: [0.95], method: "approximate" } } } },
      ])
      .toArray(),
    s.spans
      .aggregate<{ _id: string; count: number }>([
        { $match: { ...match, ...FAILED } },
        {
          $group: {
            _id: {
              $ifNull: [
                attr("web_monitor.failure_reason"),
                { $ifNull: ["$attrs.reason", { $ifNull: [{ $toString: "$httpStatus" }, "error"] }] },
              ],
            },
            count: { $sum: 1 },
          },
        },
        { $sort: { count: -1 } },
        { $limit: 10 },
      ])
      .toArray(),
    s.spans.find(match, { projection: { _id: 0 } }).sort({ durationMs: -1 }).limit(SAMPLE_LIMIT).toArray(),
    s.spans
      .find({ ...match, ...FAILED }, { projection: { _id: 0 } })
      .sort({ ts: -1 })
      .limit(SAMPLE_LIMIT)
      .toArray(),
    // Why calls were or were not cached, most common first.
    s.spans
      .aggregate<{ _id: { status: CacheStatus; reason: string | null }; count: number }>([
        { $match: match },
        { $group: { _id: { status: attr(CACHE_STATUS_ATTR), reason: attr(CACHE_REASON_ATTR) }, count: { $sum: 1 } } },
        { $match: { "_id.status": { $in: ["hit", "miss", "skip"] } } },
        { $sort: { count: -1 } },
        { $limit: 10 },
      ])
      .toArray(),
  ]);
  if (!statRows.length) return null;
  const stats = toStats(statRows[0]);
  const cacheReasons = cacheRows.map((r) => ({ status: r._id.status, reason: r._id.reason ?? "", count: r.count }));

  // The page request each call was made for, from its trace.
  const traceIds = [...new Set([...slowest, ...failures].map((c) => c.traceId).filter((t): t is string => Boolean(t)))];
  const requests = traceIds.length
    ? await s.spans
        .find({ traceId: { $in: traceIds }, kind: "server" }, { projection: { traceId: 1, name: 1 } })
        .toArray()
    : [];
  const requestOf = new Map(requests.map((r) => [r.traceId, r.name]));
  const withRequest = (c: SpanDoc) => ({
    ...c,
    request: c.traceId ? requestOf.get(c.traceId) : undefined,
    message: typeof (c.attrs?.["error.message"] ?? c.attrs?.message) === "string"
      ? String(c.attrs?.["error.message"] ?? c.attrs?.message)
      : undefined,
  });

  return {
    name: p.name,
    host: statRows[0].host ?? undefined,
    stats,
    cacheReasons,
    cacheAdvice: cacheAdvice(stats.cache, cacheReasons.find((r) => r.status === "skip")?.reason || undefined),
    chart: fillBuckets(p.filters, chart),
    p95Chart: fillBuckets(
      p.filters,
      p95Chart.map((r) => ({ _id: r._id, count: at(r.pct, 0) ?? 0 })),
    ),
    reasons: reasons.map((r) => ({ value: r._id, n: r.count })),
    slowest: slowest.map(withRequest),
    failures: failures.map(withRequest),
  };
}

export type CallDetail = NonNullable<Awaited<ReturnType<typeof getCall>>>;
