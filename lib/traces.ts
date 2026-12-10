import type { Filter } from "mongodb";
import { getStore } from "./db";
import { firstParam, matchFilters, parseFilters, type Filters } from "./filters";
import type { SpanDoc } from "./types";

// A trace is every span sharing a traceId. The Traces list shows one row
// per server request: the span the framework opens for it (kind "server").

export const PAGE_SIZE = 50;
const MAX_SPANS = 1000;

export const MIN_DURATIONS = [0, 500, 1000, 3000, 10000] as const;
const SORTS = { recent: "Most recent", slowest: "Slowest" } as const;
export type TraceSort = keyof typeof SORTS;
export const SORT_OPTIONS = Object.entries(SORTS) as [TraceSort, string][];

type SearchParams = Record<string, string | string[] | undefined>;

export type TraceListParams = {
  filters: Filters;
  q: string;
  failedOnly: boolean;
  minMs: number;
  sort: TraceSort;
  page: number;
};

export function parseTraceParams(params: SearchParams): TraceListParams {
  const minMs = Number(firstParam(params.min));
  const sort = firstParam(params.sort);
  const page = Number(firstParam(params.page));
  return {
    filters: parseFilters(params),
    q: (firstParam(params.q) ?? "").trim().slice(0, 200),
    failedOnly: firstParam(params.status) === "failed",
    minMs: (MIN_DURATIONS as readonly number[]).includes(minMs) ? minMs : 0,
    sort: sort && sort in SORTS ? (sort as TraceSort) : "recent",
    page: Number.isInteger(page) && page > 0 ? page : 1,
  };
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const FAILED: Filter<SpanDoc> = { $or: [{ ok: false }, { httpStatus: { $gte: 500 } }] };

export async function listTraces(p: TraceListParams) {
  const s = await getStore();
  const query: Filter<SpanDoc> = {
    ...matchFilters(p.filters),
    kind: "server",
    ...(p.q ? { name: { $regex: escapeRegex(p.q), $options: "i" } } : {}),
    ...(p.minMs ? { durationMs: { $gte: p.minMs } } : {}),
    ...(p.failedOnly ? FAILED : {}),
  };
  const [total, requests] = await Promise.all([
    s.spans.countDocuments(query),
    s.spans
      .find(query, { projection: { attrs: 0 } })
      .sort(p.sort === "slowest" ? { durationMs: -1, ts: -1 } : { ts: -1 })
      .skip((p.page - 1) * PAGE_SIZE)
      .limit(PAGE_SIZE)
      .toArray(),
  ]);

  // Span and error counts for the traces on this page.
  const traceIds = requests.map((r) => r.traceId).filter((t): t is string => Boolean(t));
  const [spanRows, errorRows] = traceIds.length
    ? await Promise.all([
        s.spans
          .aggregate<{ _id: string; n: number }>([
            { $match: { traceId: { $in: traceIds } } },
            { $group: { _id: "$traceId", n: { $sum: 1 } } },
          ])
          .toArray(),
        s.errors
          .aggregate<{ _id: string; n: number }>([
            { $match: { traceId: { $in: traceIds } } },
            { $group: { _id: "$traceId", n: { $sum: 1 } } },
          ])
          .toArray(),
      ])
    : [[], []];
  const spanCounts = new Map(spanRows.map((r) => [r._id, r.n]));
  const errorCounts = new Map(errorRows.map((r) => [r._id, r.n]));

  return {
    total,
    requests: requests.map((r) => ({
      ...r,
      spans: r.traceId ? (spanCounts.get(r.traceId) ?? 1) : 1,
      errors: r.traceId ? (errorCounts.get(r.traceId) ?? 0) : 0,
    })),
  };
}

export type TraceList = Awaited<ReturnType<typeof listTraces>>;

export const isTraceId = (v: string) => /^[0-9a-f]{32}$/.test(v);

export type WaterfallRow = {
  span: SpanDoc;
  depth: number;
  /** Position and width as a percentage of the whole trace. */
  offsetPct: number;
  widthPct: number;
  offsetMs: number;
};

export async function getTrace(traceId: string) {
  const s = await getStore();
  const [spans, errors, logs] = await Promise.all([
    s.spans.find({ traceId }, { projection: { _id: 0 } }).sort({ ts: 1 }).limit(MAX_SPANS).toArray(),
    s.errors.find({ traceId }, { projection: { _id: 0, data: 0 } }).sort({ ts: 1 }).limit(100).toArray(),
    s.logs.find({ traceId }, { projection: { _id: 0 } }).sort({ ts: 1 }).limit(500).toArray(),
  ]);
  if (!spans.length && !errors.length && !logs.length) return null;

  const issues = errors.length
    ? await s.issues
        .find({ fingerprint: { $in: errors.map((e) => e.fingerprint) } }, { projection: { app: 1, env: 1, fingerprint: 1 } })
        .toArray()
    : [];
  const issueKey = (i: { app: string; env: string; fingerprint: string }) => `${i.app}|${i.env}|${i.fingerprint}`;
  const issueIds = new Map(issues.map((i) => [issueKey(i), i._id.toHexString()]));

  const start = Math.min(...spans.map((sp) => sp.ts.getTime()));
  const end = Math.max(...spans.map((sp) => sp.ts.getTime() + sp.durationMs));
  const totalMs = Math.max(1, end - start);

  return {
    traceId,
    spans: spans.length,
    truncated: spans.length === MAX_SPANS,
    start: spans.length ? new Date(start) : null,
    durationMs: spans.length ? end - start : 0,
    root: spans.find((sp) => sp.kind === "server" && !spans.some((p) => p.spanId === sp.parentSpanId)) ?? spans[0],
    rows: waterfall(spans, start, totalMs),
    errors: errors.map((e) => ({ ...e, issueId: issueIds.get(issueKey(e)) })),
    logs,
  };
}

export type TraceDetail = NonNullable<Awaited<ReturnType<typeof getTrace>>>;

// Depth-first order, children by start time.
function waterfall(spans: SpanDoc[], start: number, totalMs: number): WaterfallRow[] {
  const ids = new Set(spans.map((sp) => sp.spanId));
  // The request span, if this service recorded it. Senders drop short
  // internal steps, so a span's parent may be missing; such spans hang
  // under the request span instead of floating at the top.
  const request = spans.find((sp) => sp.kind === "server" && !(sp.parentSpanId && ids.has(sp.parentSpanId)));
  const parentOf = (sp: SpanDoc) => {
    if (sp.parentSpanId && ids.has(sp.parentSpanId) && sp.parentSpanId !== sp.spanId) return sp.parentSpanId;
    if (request && sp !== request && sp.parentSpanId) return request.spanId;
    return undefined;
  };
  const children = new Map<string, SpanDoc[]>();
  const roots: SpanDoc[] = [];
  for (const sp of spans) {
    const parent = parentOf(sp);
    if (parent) {
      const list = children.get(parent) ?? [];
      list.push(sp);
      children.set(parent, list);
    } else {
      roots.push(sp);
    }
  }

  const rows: WaterfallRow[] = [];
  const seen = new Set<string>();
  const visit = (sp: SpanDoc, depth: number) => {
    if (seen.has(sp.spanId)) return;
    seen.add(sp.spanId);
    // Timestamps are whole milliseconds, so a child can appear to start a
    // fraction before its parent; keep bars inside the chart.
    const offsetMs = Math.max(0, sp.ts.getTime() - start);
    rows.push({
      span: sp,
      depth,
      offsetMs,
      offsetPct: Math.min(100, (offsetMs / totalMs) * 100),
      widthPct: Math.max(0.3, Math.min(100 - (offsetMs / totalMs) * 100, (sp.durationMs / totalMs) * 100)),
    });
    for (const child of children.get(sp.spanId) ?? []) visit(child, depth + 1);
  };
  for (const root of roots) visit(root, 0);
  return rows;
}
