import type { Document } from "mongodb";
import { getStore } from "./db";
import { filterParams, firstParam, matchFilters, parseFilters, type Filters } from "./filters";
import { errorTitle } from "./format";
import type { ErrorDoc } from "./types";

// Sessions: one visitor's activity, linked by the random session id the
// browser script adds to everything it sends. The list and the timeline are
// built from page views, clicks, failed requests and errors.

export const PAGE_SIZE = 50;
const MAX_TIMELINE = 1000;
/** How far back "before this error" looks in the visitor's session. */
const BEFORE_ERROR_MS = 30 * 60_000;
const BEFORE_ERROR_STEPS = 8;

export const SESSION_ID = /^[0-9a-zA-Z_-]{8,64}$/;

const SHOWS = { all: "All sessions", errors: "With errors", rage: "With rage clicks" } as const;
export type SessionShow = keyof typeof SHOWS;
export const SHOW_OPTIONS = Object.entries(SHOWS) as [SessionShow, string][];

type SearchParams = Record<string, string | string[] | undefined>;

export type SessionListParams = { filters: Filters; show: SessionShow; q: string; page: number };

export function parseSessionParams(params: SearchParams): SessionListParams {
  const show = firstParam(params.show);
  const page = Number(firstParam(params.page));
  return {
    filters: parseFilters(params),
    show: show && show in SHOWS ? (show as SessionShow) : "all",
    q: (firstParam(params.q) ?? "").trim().slice(0, 200),
    page: Number.isInteger(page) && page > 0 ? page : 1,
  };
}

export function sessionsHref(p: SessionListParams, page = 1) {
  const params = filterParams(p.filters);
  if (p.show !== "all") params.set("show", p.show);
  if (p.q) params.set("q", p.q);
  if (page > 1) params.set("page", String(page));
  const qs = params.toString();
  return qs ? `/sessions?${qs}` : "/sessions";
}

export function sessionHref(id: string, filters?: Filters, anchor?: string) {
  const qs = filters ? filterParams(filters).toString() : "";
  return `/sessions/${encodeURIComponent(id)}${qs ? `?${qs}` : ""}${anchor ? `#${anchor}` : ""}`;
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export type SessionRow = {
  id: string;
  start: Date;
  end: Date;
  pages: number;
  clicks: number;
  errors: number;
  rage: boolean;
  entry?: string;
  exit?: string;
  browser?: string;
  os?: string;
  env?: string;
  release?: string;
};

export type SessionList = Awaited<ReturnType<typeof listSessions>>;

export async function listSessions(p: SessionListParams) {
  const s = await getStore();
  const match = { ...matchFilters(p.filters), sessionId: { $exists: true } };
  const [result] = await s.events
    .aggregate<{ total: { n: number }[]; rows: SessionRow[] }>([
      { $match: { ...match, type: { $in: ["pageview", "click"] } } },
      { $project: { sessionId: 1, ts: 1, type: 1, route: 1, env: 1, release: 1, data: 1 } },
      // Errors too, so sessions that sent only errors (performance sampled
      // out) are listed.
      {
        $unionWith: {
          coll: "errors",
          pipeline: [
            { $match: match },
            {
              $project: {
                sessionId: 1,
                ts: 1,
                route: 1,
                env: 1,
                release: 1,
                type: { $literal: "error" },
                data: { browser: "$browser", os: "$os" },
              },
            },
          ],
        },
      },
      {
        $group: {
          _id: "$sessionId",
          start: { $min: "$ts" },
          end: { $max: "$ts" },
          pages: { $sum: { $cond: [{ $eq: ["$type", "pageview"] }, 1, 0] } },
          clicks: { $sum: { $cond: [{ $eq: ["$type", "click"] }, { $ifNull: ["$data.count", 1] }, 0] } },
          errors: { $sum: { $cond: [{ $eq: ["$type", "error"] }, 1, 0] } },
          rage: { $max: { $cond: [{ $eq: ["$data.rage", true] }, true, false] } },
          routes: { $addToSet: "$route" },
          entry: { $top: { sortBy: { ts: 1 }, output: "$route" } },
          exit: { $top: { sortBy: { ts: -1 }, output: "$route" } },
          browser: { $max: "$data.browser" },
          os: { $max: "$data.os" },
          env: { $max: "$env" },
          release: { $max: "$release" },
        },
      },
      {
        $match: {
          ...(p.show === "errors" ? { errors: { $gt: 0 } } : {}),
          ...(p.show === "rage" ? { rage: true } : {}),
          ...(p.q ? { routes: { $regex: escapeRegex(p.q), $options: "i" } } : {}),
        },
      },
      { $sort: { end: -1 } },
      {
        $facet: {
          total: [{ $count: "n" }],
          rows: [
            { $skip: (p.page - 1) * PAGE_SIZE },
            { $limit: PAGE_SIZE },
            { $project: { routes: 0 } },
            { $set: { id: "$_id" } },
            { $unset: "_id" },
          ],
        },
      },
    ])
    .toArray();
  return { total: result?.total[0]?.n ?? 0, sessions: result?.rows ?? [] };
}

// ---------------------------------------------------------------------------
// One session

export type TimelineItem = {
  ts: Date;
  kind: "page" | "click" | "request" | "vital" | "error";
  route?: string;
  title: string;
  detail?: string;
  bad?: boolean;
  issueId?: string;
  traceId?: string;
  key: string;
};

export type SessionDetail = NonNullable<Awaited<ReturnType<typeof getSession>>>;

/** Everything one session sent in the time range. */
export async function getSession(id: string, filters: Filters) {
  const s = await getStore();
  const match = { sessionId: id, ts: { $gte: filters.from, $lte: filters.to } };
  const [events, errors] = await Promise.all([
    s.events
      .find({
        ...match,
        $or: [{ type: { $in: ["pageview", "click"] } }, { type: "network", ok: false }, { type: "vital", rating: "poor" }],
      })
      .sort({ ts: 1 })
      .limit(MAX_TIMELINE)
      .toArray(),
    s.errors.find(match, { projection: { data: 0 } }).sort({ ts: 1 }).limit(MAX_TIMELINE).toArray(),
  ]);
  if (!events.length && !errors.length) return null;

  const issueIds = await issueIdsFor(errors);
  const items: TimelineItem[] = [
    ...events.map((e, i) => eventItem(e, `step-${i}`)),
    ...errors.map((e) => errorItem(e, errorAnchor(e), issueIds)),
  ].sort((a, b) => a.ts.getTime() - b.ts.getTime());

  const pageview = events.find((e) => e.type === "pageview");
  const first = items[0]!;
  const last = items[items.length - 1]!;
  const any = (events[0] ?? errors[0])!;
  return {
    id,
    app: any.app,
    env: any.env,
    release: [...events, ...errors].map((e) => e.release).find(Boolean),
    browser: (pageview?.data?.browser as string | undefined) ?? errors[0]?.browser,
    os: (pageview?.data?.os as string | undefined) ?? errors[0]?.os,
    start: first.ts,
    end: last.ts,
    pages: events.filter((e) => e.type === "pageview").length,
    clicks: events.filter((e) => e.type === "click").reduce((n, e) => n + (Number(e.data?.count) || 1), 0),
    errors: errors.length,
    truncated: events.length >= MAX_TIMELINE || errors.length >= MAX_TIMELINE,
    items,
  };
}

type EventLike = {
  ts: Date;
  type: string;
  route?: string;
  name?: string;
  value?: number;
  status?: number;
  durationMs?: number;
  traceId?: string;
  data?: Record<string, unknown>;
};

function eventItem(e: EventLike, key: string): TimelineItem {
  const base = { ts: e.ts, route: e.route, key };
  switch (e.type) {
    case "pageview":
      return { ...base, kind: "page", title: e.route ?? "/" };
    case "click": {
      const text = typeof e.data?.text === "string" ? `“${e.data.text}”` : undefined;
      const count = Number(e.data?.count) > 1 ? `${e.data?.count}×` : undefined;
      const href = typeof e.data?.href === "string" ? `→ ${e.data.href}` : undefined;
      return {
        ...base,
        kind: "click",
        title: text ?? e.name ?? "element",
        detail: [text ? e.name : undefined, href, count, e.data?.rage ? "rage clicks" : undefined].filter(Boolean).join(" · "),
        bad: e.data?.rage === true,
      };
    }
    case "network":
      return {
        ...base,
        kind: "request",
        title: `Request failed: ${e.name ?? "unknown"}`,
        traceId: e.traceId,
        detail: [e.status ? `status ${e.status}` : (e.data?.error as string | undefined), e.durationMs ? `${Math.round(e.durationMs)} ms` : undefined]
          .filter(Boolean)
          .join(" · "),
        bad: true,
      };
    default:
      return { ...base, kind: "vital", title: `Poor ${e.name}`, detail: e.value !== undefined ? String(Math.round(e.value * 100) / 100) : undefined, bad: true };
  }
}

/** The timeline anchor of an error, so the issue page can link to it in its session. */
export const errorAnchor = (e: Pick<ErrorDoc, "ts" | "fingerprint">) => `error-${e.ts.getTime()}-${e.fingerprint.slice(0, 8)}`;

function errorItem(e: ErrorDoc, key: string, issueIds: Map<string, string>): TimelineItem {
  return {
    ts: e.ts,
    route: e.route,
    key,
    kind: "error",
    title: errorTitle(e.name, e.message),
    detail: [e.source === "server" ? "server" : undefined, e.kind].filter(Boolean).join(" · ") || undefined,
    bad: true,
    issueId: issueIds.get(`${e.app}|${e.env}|${e.fingerprint}`),
    traceId: e.traceId,
  };
}

async function issueIdsFor(errors: Pick<ErrorDoc, "app" | "env" | "fingerprint">[]) {
  if (!errors.length) return new Map<string, string>();
  const s = await getStore();
  const issues = await s.issues
    .find({ fingerprint: { $in: [...new Set(errors.map((e) => e.fingerprint))] } }, { projection: { app: 1, env: 1, fingerprint: 1 } })
    .toArray();
  return new Map(issues.map((i) => [`${i.app}|${i.env}|${i.fingerprint}`, i._id.toHexString()]));
}

/**
 * What the visitor did in the minutes before an error: the last page views,
 * clicks and failed requests of its session.
 */
export async function stepsBefore(error: Pick<ErrorDoc, "sessionId" | "ts">): Promise<TimelineItem[]> {
  if (!error.sessionId) return [];
  const s = await getStore();
  const events = await s.events
    .find({
      sessionId: error.sessionId,
      ts: { $gte: new Date(error.ts.getTime() - BEFORE_ERROR_MS), $lte: error.ts },
      $or: [{ type: { $in: ["pageview", "click"] } }, { type: "network", ok: false }],
    } as Document)
    .sort({ ts: -1 })
    .limit(BEFORE_ERROR_STEPS)
    .toArray();
  return events.reverse().map((e, i) => eventItem(e, `b${i}`));
}
