import { ObjectId, type Filter } from "mongodb";
import { getStore } from "./db";
import { bucketStart, fillBuckets, firstParam, matchFilters, parseFilters, type Filters } from "./filters";
import { deployMarkers } from "./deploys";
import { stepsBefore } from "./sessions";
import { timeline } from "./timeline";
import { createStackResolver, type ResolvedStack } from "./sourcemaps";
import type { IssueDoc, IssueStatus, Source } from "./types";

export const ISSUE_STATUSES: IssueStatus[] = ["open", "resolved", "ignored"];
export const PAGE_SIZE = 50;

const SORTS = {
  lastSeen: "Last seen",
  count: "Most events (all time)",
  firstSeen: "Newest",
} as const;
export type IssueSort = keyof typeof SORTS;
export const SORT_OPTIONS = Object.entries(SORTS) as [IssueSort, string][];

type SearchParams = Record<string, string | string[] | undefined>;

export type IssueListParams = {
  filters: Filters;
  status: IssueStatus | "all";
  source: Source | "all";
  q: string;
  sort: IssueSort;
  page: number;
};

export function parseIssueParams(params: SearchParams): IssueListParams {
  const status = firstParam(params.status);
  const source = firstParam(params.source);
  const sort = firstParam(params.sort);
  const page = Number(firstParam(params.page));
  return {
    filters: parseFilters(params),
    status: status === "all" || ISSUE_STATUSES.includes(status as IssueStatus) ? (status as IssueStatus | "all") : "open",
    source: source === "browser" || source === "server" ? source : "all",
    q: (firstParam(params.q) ?? "").trim().slice(0, 200),
    sort: sort && sort in SORTS ? (sort as IssueSort) : "lastSeen",
    page: Number.isInteger(page) && page > 0 ? page : 1,
  };
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Issues carry only their last release, so a release filter selects the
 * issues that have an occurrence in that release within the range.
 */
export async function releaseIssueFilter(filters: Filters): Promise<Filter<IssueDoc>> {
  if (filters.release === "all") return {};
  const s = await getStore();
  const fingerprints = await s.errors.distinct("fingerprint", matchFilters(filters));
  return { fingerprint: { $in: fingerprints } };
}

/** Issues with an occurrence in the selected range. */
export async function listIssues(p: IssueListParams) {
  const s = await getStore();
  const { env, from, to } = p.filters;
  const base: Filter<IssueDoc> = {
    ...(await releaseIssueFilter(p.filters)),
    lastSeen: { $gte: from, $lte: to },
    ...(env !== "all" ? { env } : {}),
    ...(p.source !== "all" ? { source: p.source } : {}),
    ...(p.q ? { title: { $regex: escapeRegex(p.q), $options: "i" } } : {}),
  };
  const query = p.status === "all" ? base : { ...base, status: p.status };

  const [statusRows, total, issues] = await Promise.all([
    s.issues.aggregate<{ _id: IssueStatus; n: number }>([{ $match: base }, { $group: { _id: "$status", n: { $sum: 1 } } }]).toArray(),
    s.issues.countDocuments(query),
    s.issues
      .find(query)
      .sort({ [p.sort]: -1, _id: -1 })
      .skip((p.page - 1) * PAGE_SIZE)
      .limit(PAGE_SIZE)
      .toArray(),
  ]);

  // Occurrences in the selected range, for the issues on this page.
  const rangeRows = issues.length
    ? await s.errors
        .aggregate<{ _id: { app: string; env: string; fingerprint: string }; n: number }>([
          { $match: { ...matchFilters(p.filters), fingerprint: { $in: issues.map((i) => i.fingerprint) } } },
          { $group: { _id: { app: "$app", env: "$env", fingerprint: "$fingerprint" }, n: { $sum: 1 } } },
        ])
        .toArray()
    : [];
  const key = (i: { app: string; env: string; fingerprint: string }) => `${i.app}|${i.env}|${i.fingerprint}`;
  const inRange = new Map(rangeRows.map((r) => [key(r._id), r.n]));

  // Occurrences over time for the whole filtered list (not just this page).
  // Status and text filters live on issues, so they narrow the errors by the
  // matching issues' fingerprints.
  const t = timeline(p.filters);
  const narrowed = p.status !== "all" || p.q !== "";
  const fingerprints = narrowed ? await s.issues.distinct("fingerprint", query) : null;
  const [timelineRows, markers] = await Promise.all([
    fingerprints && !fingerprints.length
      ? []
      : s.errors
          .aggregate<{ _id: { t: number; source: Source }; n: number }>([
            {
              $match: {
                ...matchFilters(p.filters),
                ...(p.source !== "all" ? { source: p.source } : {}),
                ...(fingerprints ? { fingerprint: { $in: fingerprints } } : {}),
              },
            },
            { $group: { _id: { t: t.bucket, source: "$source" }, n: { $sum: 1 } } },
          ])
          .toArray(),
    deployMarkers(p.filters),
  ]);
  const sources: Source[] = p.source === "all" ? ["browser", "server"] : [p.source];
  const chart = {
    times: t.times,
    stepMs: t.step,
    markers,
    series: sources.map((source) => ({
      source,
      ...t.series(
        source === "browser" ? "Browser errors" : "Server errors",
        timelineRows.filter((r) => r._id.source === source).map((r) => ({ t: r._id.t, v: r.n })),
      ),
    })),
  };

  const statusCounts = { open: 0, resolved: 0, ignored: 0 } as Record<IssueStatus, number>;
  for (const row of statusRows) statusCounts[row._id] = row.n;

  return {
    total,
    statusCounts,
    issues: issues.map((i) => ({ ...i, id: i._id.toHexString(), inRange: inRange.get(key(i)) ?? 0 })),
    chart,
  };
}

export type IssueList = Awaited<ReturnType<typeof listIssues>>;

export function parseIssueId(id: string) {
  return /^[0-9a-f]{24}$/.test(id) ? new ObjectId(id) : null;
}

const breakdown = (field: string) => [
  { $group: { _id: `$${field}`, n: { $sum: 1 } } },
  { $sort: { n: -1 } },
  { $limit: 8 },
];

type Facets = {
  chart: { _id: Date; count: number }[];
  routes: { _id: string | null; n: number }[];
  browsers: { _id: string | null; n: number }[];
  os: { _id: string | null; n: number }[];
  releases: { _id: string | null; n: number }[];
  total: { n: number }[];
  sessions: { n: number }[];
};

/** One issue with its occurrences in the selected range. */
export async function getIssue(id: ObjectId, filters: Filters) {
  const s = await getStore();
  const issue = await s.issues.findOne({ _id: id });
  if (!issue) return null;

  const match = { app: issue.app, env: issue.env, fingerprint: issue.fingerprint, ts: { $gte: filters.from, $lte: filters.to } };
  const [[facets], recent] = await Promise.all([
    s.errors
      .aggregate<Facets>([
        { $match: match },
        {
          $facet: {
            chart: [{ $group: { _id: bucketStart(filters), count: { $sum: 1 } } }],
            routes: breakdown("route"),
            browsers: breakdown("browser"),
            os: breakdown("os"),
            releases: breakdown("release"),
            total: [{ $count: "n" }],
            sessions: [{ $match: { sessionId: { $exists: true } } }, { $group: { _id: "$sessionId" } }, { $count: "n" }],
          },
        },
      ])
      .toArray(),
    s.errors.find(match, { projection: { _id: 0 } }).sort({ ts: -1 }).limit(20).toArray(),
  ]);

  // Browser stacks are minified; map them back to the original source.
  // A failure here only costs the readable stack, not the page.
  let stacks: (ResolvedStack | null)[] = [];
  // What each visitor did just before the error, from their session.
  const before = await Promise.all(
    recent.map((e) =>
      stepsBefore(e).catch((err) => {
        console.error("Failed to load session steps:", err);
        return [];
      }),
    ),
  );
  if (issue.source === "browser") {
    const resolve = createStackResolver(issue.app);
    stacks = await Promise.all(
      recent.map((e) =>
        resolve(e.stack, e.release).catch((err) => {
          console.error("Failed to resolve stack:", err);
          return null;
        }),
      ),
    );
  }

  const rows = (list: { _id: string | null; n: number }[]) => list.map((r) => ({ value: r._id ?? "unknown", n: r.n }));
  return {
    issue: { ...issue, id: issue._id.toHexString() },
    inRange: facets?.total[0]?.n ?? 0,
    sessions: facets?.sessions[0]?.n ?? 0,
    chart: fillBuckets(filters, facets?.chart ?? []),
    routes: rows(facets?.routes ?? []),
    browsers: rows(facets?.browsers ?? []),
    os: rows(facets?.os ?? []),
    releases: rows(facets?.releases ?? []),
    recent: recent.map((e, i) => ({ ...e, resolved: stacks[i] ?? null, before: before[i] ?? [] })),
  };
}

export async function setIssueStatus(id: ObjectId, status: IssueStatus) {
  const s = await getStore();
  await s.issues.updateOne(
    { _id: id },
    status === "resolved"
      ? { $set: { status, resolvedAt: new Date() } }
      : { $set: { status }, $unset: { resolvedAt: "" } },
  );
}
