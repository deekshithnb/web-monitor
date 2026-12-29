import { getStore } from "./db";
import { diagnose, type Issue } from "./diagnosis";
import { bucketStart, fillBuckets, matchFilters, type Filters } from "./filters";
import { formatPercent, formatVital } from "./format";
import { healthBreakdown, type VitalName } from "./insights";
import { getIngestStatus } from "./ingest-status";
import type { Overview } from "./overview";
import { slowBreakdowns, vitalSummaries } from "./performance";

// The top of the Overview: a one-line status with the health score and what
// lowered it, key numbers compared with the previous period of the same
// length, a short ranked "Needs attention" list, and whether data is still
// arriving. Built on getOverview's figures plus a few small queries.

/** No data for this long and the Overview shows the data-flow checklist. */
export const QUIET_AFTER_MS = 30 * 60_000;
/** Ingest answers older than this are left out of the checklist. */
const RECENT_MS = 24 * 3600_000;
const MAX_ATTENTION = 5;
/** Upstream calls failing at least this share (and 3 times) need attention. */
const FAILING_SHARE = 0.05;
/** Page views changing less than this share count as steady traffic. */
const STEADY_SHARE = 0.25;

const p75Of = (input: string) => ({ $percentile: { input, p: [0.75], method: "approximate" } });
const firstValue = (v: unknown) => (Array.isArray(v) && typeof v[0] === "number" ? v[0] : null);

/** The same filters, one range earlier: 24 hours before the last 24 hours. */
export function previousPeriod(filters: Filters): Filters {
  const length = filters.to.getTime() - filters.from.getTime();
  return { ...filters, from: new Date(filters.from.getTime() - length), to: filters.from };
}

/** The handful of figures the key numbers compare. */
async function periodFigures(filters: Filters) {
  const s = await getStore();
  const match = matchFilters(filters);
  const [pageViews, browserErrors, network, vitals] = await Promise.all([
    s.events.countDocuments({ ...match, type: "pageview" }),
    s.errors.countDocuments({ ...match, source: "browser" }),
    s.events
      .aggregate<{ calls: number; failed: number }>([
        { $match: { ...match, type: "network" } },
        { $group: { _id: null, calls: { $sum: 1 }, failed: { $sum: { $cond: [{ $eq: ["$ok", false] }, 1, 0] } } } },
      ])
      .toArray(),
    s.events
      .aggregate<{ _id: VitalName; p75: number[] }>([
        { $match: { ...match, type: "vital", name: { $in: ["LCP", "TTFB"] } } },
        { $group: { _id: "$name", p75: p75Of("$value") } },
      ])
      .toArray(),
  ]);
  const vital = (name: VitalName) => firstValue(vitals.find((v) => v._id === name)?.p75);
  return {
    pageViews,
    browserErrors,
    networkCalls: network[0]?.calls ?? 0,
    failedNetwork: network[0]?.failed ?? 0,
    lcp: vital("LCP"),
    ttfb: vital("TTFB"),
  };
}

export type Figures = Awaited<ReturnType<typeof periodFigures>>;

/** When the monitor last stored anything, from the newest document ids (server time, not browser clocks). */
async function lastReceived() {
  const s = await getStore();
  const newest = await Promise.all(
    [s.events, s.errors, s.spans, s.logs].map((c) => c.findOne({}, { sort: { _id: -1 }, projection: { _id: 1 } })),
  );
  const times = newest.filter((d) => d !== null).map((d) => d!._id.getTimestamp().getTime());
  return times.length ? new Date(Math.max(...times)) : null;
}

export type AttentionItem = { rating: "warn" | "poor"; title: string; detail: string; href: string; action: string };
export type CheckItem = { state: "ok" | "fail" | "unknown"; text: string; detail?: string };

export type Home = Awaited<ReturnType<typeof getHome>>;

export async function getHome(filters: Filters, o: Overview) {
  const s = await getStore();
  const match = matchFilters(filters);
  const issueEnv = filters.env !== "all" ? { env: filters.env } : {};
  const sinceFrom = { $gte: filters.from, $lte: filters.to };
  const [current, previous, summary, breakdown, spark, issues, received, ingest] = await Promise.all([
    periodFigures(filters),
    periodFigures(previousPeriod(filters)),
    vitalSummaries(match),
    slowBreakdowns(match),
    sparklines(filters),
    s.issues
      .find({ ...issueEnv, status: { $ne: "ignored" }, $or: [{ firstSeen: sinceFrom }, { reopenedAt: sinceFrom }] })
      .sort({ count: -1 })
      .limit(3)
      .project<{ _id: { toHexString(): string }; title: string; count: number; lastRoute?: string; reopenedAt?: Date }>({ title: 1, count: 1, lastRoute: 1, reopenedAt: 1 })
      .toArray(),
    lastReceived(),
    getIngestStatus(),
  ]);

  const diagnosis = diagnose({ summary, breakdown, longTasks: { count: o.longTasks, blockingMs: o.blockingMs }, views: o.pageViews });
  const health = healthBreakdown(o);
  return {
    health,
    status: statusLine(diagnosis, o.newIssues, current.pageViews, previous.pageViews),
    current,
    previous,
    spark,
    attention: attentionItems(
      diagnosis,
      issues.map((i) => ({ id: i._id.toHexString(), title: i.title, count: i.count, route: i.lastRoute, reopened: !!i.reopenedAt })),
      o.upstream,
    ),
    received,
    quiet: !received || Date.now() - received.getTime() > QUIET_AFTER_MS,
    checks: dataFlowChecks(ingest),
  };
}

/** Page views, errors and failed requests per chart bucket, for the key numbers' sparklines. */
async function sparklines(filters: Filters) {
  const s = await getStore();
  const match = matchFilters(filters);
  const series = async (collection: "events" | "errors", extra: object) => {
    const rows = await s[collection]
      .aggregate<{ _id: Date; count: number }>([{ $match: { ...match, ...extra } }, { $group: { _id: bucketStart(filters), count: { $sum: 1 } } }])
      .toArray();
    return fillBuckets(filters, rows).map((b) => b.count);
  };
  const [views, errors, failed] = await Promise.all([
    series("events", { type: "pageview" }),
    series("errors", { source: "browser" }),
    series("events", { type: "network", ok: false }),
  ]);
  return { views, errors, failed };
}

export const NO_DATA = "No data in this time range";

const VERDICT: Record<Issue["vital"], string> = {
  TTFB: "Pages load slowly",
  LCP: "Pages load slowly",
  FCP: "Pages are slow to appear",
  INP: "Clicks feel slow",
  CLS: "Pages jump while loading",
  JS: "Heavy JavaScript slows pages down",
};

/** "server takes 2.79 s" for the status line. */
function verdictDetail(issue: Issue) {
  const value = issue.figure.split(" for most visits")[0];
  switch (issue.vital) {
    case "TTFB":
      return `server takes ${value}`;
    case "LCP":
      return `main content takes ${value}`;
    case "FCP":
      return `first paint takes ${value}`;
    case "INP":
      return `clicks take ${value} to respond`;
    case "CLS":
      return `layout shift ${value}`;
    default:
      return issue.figure;
  }
}

/** The one-line verdict: the worst problem, new issues and how traffic compares. */
export function statusLine(diagnosis: Issue[], newIssues: number, views: number, previousViews: number) {
  const worst = diagnosis[0];
  const details: string[] = [];
  if (worst) details.push(verdictDetail(worst));
  if (newIssues) details.push(`${newIssues} new ${newIssues === 1 ? "issue" : "issues"}`);
  if (previousViews > 0) {
    const change = (views - previousViews) / previousViews;
    details.push(Math.abs(change) < STEADY_SHARE ? "traffic steady" : `traffic ${change > 0 ? "up" : "down"} ${formatPercent(Math.abs(change))}`);
  }
  const headline = worst ? VERDICT[worst.vital] : newIssues ? "New errors need a look" : views ? "Everything looks healthy" : NO_DATA;
  return { headline, details, rating: worst?.rating ?? (newIssues ? "warn" : "good") };
}

type IssueLine = { id: string; title: string; count: number; route?: string; reopened: boolean };

/**
 * At most five things to look at, worst first: performance problems (from
 * the diagnosis), new or reopened issues, and upstream calls that fail.
 */
export function attentionItems(diagnosis: Issue[], issues: IssueLine[], upstream: Overview["upstream"]): AttentionItem[] {
  const items: AttentionItem[] = [];
  for (const d of diagnosis) {
    items.push({
      rating: d.rating,
      title: d.title,
      detail: `${d.figure}${d.affected ? ` · ${formatPercent(d.affected)} of visits affected` : ""}`,
      href: "/performance#diagnosis",
      action: "See fixes",
    });
  }
  for (const i of issues) {
    items.push({
      rating: i.count >= 5 ? "poor" : "warn",
      title: `${i.reopened ? "Reopened" : "New"} issue: ${i.title}`,
      detail: `${i.route ? `${i.route} · ` : ""}${i.count} ${i.count === 1 ? "time" : "times"}`,
      href: `/issues/${i.id}`,
      action: "Open issue",
    });
  }
  for (const u of upstream) {
    const share = u.calls ? u.failures / u.calls : 0;
    if (u.failures < 3 || share < FAILING_SHARE) continue;
    items.push({
      rating: share >= 0.2 ? "poor" : "warn",
      title: `${u.name} is failing`,
      detail: `${formatPercent(share)} of ${u.calls} calls failed`,
      href: `/requests/call?name=${encodeURIComponent(u.name)}`,
      action: "See calls",
    });
  }
  // Stable sort keeps the source order (performance, issues, upstream) within each rating.
  const order = { poor: 0, warn: 1 };
  return items.sort((a, b) => order[a.rating] - order[b.rating]).slice(0, MAX_ATTENTION);
}

/** Why data may not be arriving, from the monitor's own settings and recent ingest answers. */
export function dataFlowChecks(
  ingest: Awaited<ReturnType<typeof getIngestStatus>>,
  env: { production: boolean; ingestKeySet: boolean } = { production: process.env.NODE_ENV === "production", ingestKeySet: !!process.env.INGEST_KEY },
  now = Date.now(),
): CheckItem[] {
  const recent = (o: keyof typeof ingest) => {
    const x = ingest[o];
    return x && now - x.lastAt.getTime() < RECENT_MS ? x : undefined;
  };
  const checks: CheckItem[] = [];
  const noKey = recent("no-key");
  checks.push(
    env.production && !env.ingestKeySet
      ? { state: "fail", text: "`INGEST_KEY` is not set on the monitor, so it refuses all data", detail: noKey ? `${noKey.count} batches refused, the last ${agoText(noKey.lastAt, now)}` : undefined }
      : { state: "ok", text: env.ingestKeySet ? "`INGEST_KEY` is set on the monitor" : "`INGEST_KEY` is not needed outside production" },
  );
  const wrongKey = recent("wrong-key");
  checks.push(
    wrongKey
      ? { state: "fail", text: "Batches are being refused for a wrong key: the site's `WEB_MONITOR_KEY` must equal the monitor's `INGEST_KEY`", detail: `${wrongKey.count} refused, the last ${agoText(wrongKey.lastAt, now)}` }
      : { state: "ok", text: "No batches refused for a wrong key" },
  );
  const site = recent("accepted-site");
  const anyRequest = site ?? recent("accepted-direct") ?? wrongKey ?? noKey ?? recent("too-large") ?? recent("bad-json");
  checks.push(
    site
      ? { state: "ok", text: "The site's ingest route is delivering data", detail: `last batch ${agoText(site.lastAt, now)}` }
      : anyRequest
        ? { state: "ok", text: "Requests are reaching the monitor", detail: `last ${agoText(anyRequest.lastAt, now)}` }
        : { state: "unknown", text: "No requests from a site in the last 24 hours: check `WEB_MONITOR_URL` on the site and that `/api/web-monitor/ingest` is deployed" },
  );
  const tooLarge = recent("too-large");
  if (tooLarge) checks.push({ state: "fail", text: "Some batches are too large and were refused", detail: `${tooLarge.count} refused, the last ${agoText(tooLarge.lastAt, now)}` });
  checks.push({
    state: "unknown",
    text: "If the site asks for consent, the script sends nothing until it calls `setConsent(true)` after the visitor accepts",
  });
  return checks;
}

function agoText(at: Date, now: number) {
  const min = Math.round((now - at.getTime()) / 60_000);
  return min < 1 ? "under a minute ago" : min < 60 ? `${min} min ago` : `${Math.round(min / 60)} h ago`;
}

/** The figure's change against the previous period, and whether that is better or worse. */
export function trend(current: number | null, previous: number | null, kind: "count" | "ms" | "rate", lowerIsBetter: boolean | null) {
  if (current === null || previous === null) return null;
  if (kind === "count" && previous === 0) return current ? { text: "new this period", tone: "neutral" as const } : null;
  const diff = current - previous;
  const steady = kind === "count" ? Math.abs(diff) / previous < 0.02 : kind === "ms" ? Math.abs(diff) < 50 : Math.abs(diff) < 0.001;
  if (steady) return { text: "no change", tone: "neutral" as const };
  const text =
    kind === "count"
      ? `${formatPercent(Math.abs(diff) / previous)} ${diff > 0 ? "more" : "fewer"}`
      : kind === "ms"
        ? `${formatVital("LCP", Math.abs(diff))} ${diff > 0 ? "slower" : "faster"}`
        : `${(Math.abs(diff) * 100).toFixed(1)} points ${diff > 0 ? "higher" : "lower"}`;
  const tone = lowerIsBetter === null ? ("neutral" as const) : (diff < 0) === lowerIsBetter ? ("good" as const) : ("bad" as const);
  return { text, tone, up: diff > 0 };
}
