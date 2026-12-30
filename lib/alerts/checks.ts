import type { Filter } from "mongodb";
import { getStore } from "../db";
import { formatTime } from "../format";
import { compareReleases, formatRate, recentReleases, releaseDetail, releaseHref } from "../releases";
import { liveAt } from "../deploys";
import type { AlertRuleDoc, ErrorDoc, IssueDoc } from "../types";

// Evaluates one alert rule. Returns what should be reported: one trigger per
// subject (an issue, a vital, an upstream call), each with a key so the
// cooldown applies per subject.

export type Trigger = {
  key: string;
  title: string;
  lines: string[];
  /** Dashboard path to open, e.g. /issues/<id>. */
  path: string;
};

/** More new issues than this in one check are reported as one summary. */
const MAX_ISSUE_ALERTS = 5;

const envMatch = (rule: AlertRuleDoc) => (rule.env !== "all" ? { env: rule.env } : {});
const sourceMatch = (rule: AlertRuleDoc) => (rule.source !== "all" ? { source: rule.source } : {});
const rangeQuery = (rule: AlertRuleDoc) =>
  `range=1h${rule.env !== "all" ? `&env=${encodeURIComponent(rule.env)}` : ""}`;
const windowStart = (now: Date, minutes = 5) => new Date(now.getTime() - minutes * 60_000);

/**
 * `since` is the end of the previous check; issues created or reopened after
 * it and up to `now` are new to this check. Threshold rules look at the
 * window that ends now.
 */
export async function evaluateRule(rule: AlertRuleDoc, since: Date, now: Date): Promise<Trigger[]> {
  switch (rule.kind) {
    case "new_issue":
      return issueTriggers(rule, { createdAt: { $gt: since, $lte: now } }, "New issue");
    case "reopened_issue":
      return issueTriggers(rule, { reopenedAt: { $gt: since, $lte: now } }, "Issue came back");
    case "error_spike":
      return errorSpike(rule, now);
    case "vital_regression":
      return vitalRegression(rule, now);
    case "upstream_failing":
      return upstreamFailing(rule, now);
    case "bad_release":
      return badRelease(rule, now);
    case "action_failing":
      return actionFailing(rule, now);
    case "event_absent":
      return eventAbsent(rule, now);
  }
}

// Server actions and business events are read from their 5-minute rollups;
// the window is rounded down to whole buckets.
const bucketFloor = (t: number, ms: number) => new Date(Math.floor(t / ms) * ms);

async function actionFailing(rule: AlertRuleDoc, now: Date): Promise<Trigger[]> {
  const s = await getStore();
  const { windowMinutes = 15, minCalls = 10, failurePercent = 5, actionName } = rule.params;
  const rows = await s.rollups
    .aggregate<{ _id: string; calls: number; failures: number }>([
      {
        $match: {
          kind: "action",
          gran: "5m",
          t: { $gte: bucketFloor(now.getTime() - windowMinutes * 60_000, 300_000), $lte: now },
          ...envMatch(rule),
          ...(actionName ? { name: actionName } : {}),
        },
      },
      { $group: { _id: "$name", calls: { $sum: "$n" }, failures: { $sum: { $add: [{ $ifNull: ["$fail", 0] }, { $ifNull: ["$err", 0] }] } } } },
    ])
    .toArray();
  return rows
    .filter((r) => r.calls >= minCalls && (r.failures / r.calls) * 100 >= failurePercent)
    .sort((a, b) => b.failures / b.calls - a.failures / a.calls)
    .slice(0, 5)
    .map((r) => ({
      key: `action:${r._id}`,
      title: `Server action failing: ${r._id}`,
      lines: [`${r.failures} of ${r.calls} calls failed (${Math.round((r.failures / r.calls) * 100)}%) in the last ${windowMinutes} min${rule.env !== "all" ? ` (${rule.env})` : ""}.`],
      path: `/actions?${rangeQuery(rule)}`,
    }));
}

/** Fires when the event has arrived in the past week but not in the window, so unused events never alert. */
async function eventAbsent(rule: AlertRuleDoc, now: Date): Promise<Trigger[]> {
  const s = await getStore();
  const { windowMinutes = 30, eventName } = rule.params;
  if (!eventName) return [];
  const match = { kind: "event" as const, name: eventName, ...envMatch(rule) };
  const [recent, week] = await Promise.all([
    s.rollups.countDocuments({ ...match, gran: "5m", t: { $gte: bucketFloor(now.getTime() - windowMinutes * 60_000, 300_000), $lte: now } }),
    s.rollups
      .aggregate<{ n: number }>([
        { $match: { ...match, gran: "1h", t: { $gte: new Date(now.getTime() - 7 * 86400_000), $lte: now } } },
        { $group: { _id: null, n: { $sum: "$n" } } },
      ])
      .toArray(),
  ]);
  const weekly = week[0]?.n ?? 0;
  if (recent > 0 || weekly === 0) return [];
  return [
    {
      key: `event-absent:${eventName}`,
      title: `No ${eventName} events in the last ${windowMinutes} min`,
      lines: [
        `About ${Math.max(1, Math.round(weekly / (7 * 24)))} per hour arrived over the past week${rule.env !== "all" ? ` (${rule.env})` : ""}.`,
        "Check checkout, payments and recent deploys.",
      ],
      path: `/events?${rangeQuery(rule)}`,
    },
  ];
}

/**
 * Each release that went live within the window, once it has enough page views
 * (or server requests), compared with the release before it. The key is the
 * release, so each bad release alerts once per cooldown.
 */
async function badRelease(rule: AlertRuleDoc, now: Date): Promise<Trigger[]> {
  const p = { ...rule.params };
  const releases = await recentReleases(rule.env, p.windowHours ?? 24, now);
  const triggers: Trigger[] = [];
  for (const d of releases.slice(0, 20)) {
    const detail = await releaseDetail(d);
    if (!detail) continue;
    const comparison = compareReleases(detail.stats, detail.previousStats, {
      minSessions: p.minSessions,
      factor: p.factor,
      minRatePercent: p.minRatePercent,
      minNewIssues: p.minNewIssues,
    });
    if (comparison.verdict !== "worse") continue;
    const at = liveAt(d);
    triggers.push({
      key: `release:${d.app}:${d.env}:${d.release}`,
      title: `Bad release: ${d.release} (${d.app}, ${d.env})`,
      lines: [
        ...comparison.reasons,
        `Previous release: ${detail.previous?.release ?? "none"}; error rate before ${formatRate(comparison.basis, comparison.previousRate)}.`,
        [at ? `Live since ${formatTime(at)}` : undefined, d.commit ? `commit ${d.commit.slice(0, 12)}` : undefined, d.deployedBy ? `by ${d.deployedBy}` : undefined]
          .filter(Boolean)
          .join(" · "),
        ...detail.newIssues.slice(0, 3).map((i) => `• New: ${i.title}`),
      ].filter(Boolean),
      path: releaseHref(d),
    });
  }
  return triggers;
}

async function issueTriggers(rule: AlertRuleDoc, when: Filter<IssueDoc>, label: string): Promise<Trigger[]> {
  const s = await getStore();
  const issues = await s.issues
    .find({ ...when, ...envMatch(rule), ...sourceMatch(rule), status: "open" })
    .sort({ firstSeen: 1 })
    .limit(100)
    .toArray();
  const describe = (i: (typeof issues)[number]) =>
    [i.source, i.env, i.lastRoute, i.lastRelease ? `release ${i.lastRelease}` : undefined].filter(Boolean).join(" · ");

  if (issues.length > MAX_ISSUE_ALERTS) {
    return [
      {
        key: `batch:${issues.map((i) => i.fingerprint).join(",").slice(0, 200)}`,
        title: `${issues.length} issues: ${label.toLowerCase()}`,
        lines: issues.slice(0, 10).map((i) => `• ${i.title} (${describe(i)})`),
        path: `/issues?${rangeQuery(rule)}&sort=firstSeen`,
      },
    ];
  }
  return issues.map((i) => ({
    key: `issue:${i.fingerprint}`,
    title: `${label}: ${i.title}`,
    lines: [describe(i), `${i.count} ${i.count === 1 ? "event" : "events"} · first seen ${formatTime(i.firstSeen)}`],
    path: `/issues/${i._id.toHexString()}`,
  }));
}

async function errorSpike(rule: AlertRuleDoc, now: Date): Promise<Trigger[]> {
  const s = await getStore();
  const { windowMinutes = 5, minCount = 20, factor = 3 } = rule.params;
  const start = windowStart(now, windowMinutes);
  // The usual rate comes from the hour before the window.
  const baselineStart = new Date(start.getTime() - 60 * 60_000);
  const match: Filter<ErrorDoc> = { ...envMatch(rule), ...sourceMatch(rule) };
  const [count, baseline] = await Promise.all([
    s.errors.countDocuments({ ...match, ts: { $gt: start, $lte: now } }),
    s.errors.countDocuments({ ...match, ts: { $gt: baselineStart, $lte: start } }),
  ]);
  const usual = (baseline * windowMinutes) / 60;
  if (count < minCount || count < factor * Math.max(usual, 1)) return [];

  const top = await s.errors
    .aggregate<{ _id: string; n: number; message: string; name?: string }>([
      { $match: { ...match, ts: { $gt: start, $lte: now } } },
      { $group: { _id: "$fingerprint", n: { $sum: 1 }, message: { $first: "$message" }, name: { $first: "$name" } } },
      { $sort: { n: -1 } },
      { $limit: 3 },
    ])
    .toArray();
  return [
    {
      key: "spike",
      title: `Error spike: ${count} errors in ${windowMinutes} min`,
      lines: [
        `Usually about ${Math.round(usual * 10) / 10} in ${windowMinutes} min${rule.env !== "all" ? ` (${rule.env})` : ""}.`,
        ...top.map((t) => `• ${t.n}× ${t.name ? `${t.name}: ` : ""}${t.message.slice(0, 120)}`),
      ],
      path: `/issues?${rangeQuery(rule)}&sort=count`,
    },
  ];
}

async function vitalRegression(rule: AlertRuleDoc, now: Date): Promise<Trigger[]> {
  const s = await getStore();
  const { vital = "LCP", windowMinutes = 30, minSamples = 20, threshold = 4000 } = rule.params;
  const [row] = await s.events
    .aggregate<{ p75: number[]; samples: number }>([
      { $match: { ...envMatch(rule), type: "vital", name: vital, ts: { $gt: windowStart(now, windowMinutes), $lte: now } } },
      { $group: { _id: null, p75: { $percentile: { input: "$value", p: [0.75], method: "approximate" } }, samples: { $sum: 1 } } },
    ])
    .toArray();
  const p75 = row?.p75[0];
  if (!row || row.samples < minSamples || p75 === undefined || p75 <= threshold) return [];
  const show = (v: number) => (vital === "CLS" ? v.toFixed(3) : `${(v / 1000).toFixed(2)} s`);
  return [
    {
      key: `vital:${vital}`,
      title: `Slow pages: ${vital} p75 is ${show(p75)}`,
      lines: [`Limit ${show(threshold)}; ${row.samples} samples in the last ${windowMinutes} min${rule.env !== "all" ? ` (${rule.env})` : ""}.`],
      path: `/performance?${rangeQuery(rule)}&vital=${vital}`,
    },
  ];
}

async function upstreamFailing(rule: AlertRuleDoc, now: Date): Promise<Trigger[]> {
  const s = await getStore();
  const { windowMinutes = 10, minCalls = 10, failurePercent = 20, callName } = rule.params;
  const rows = await s.spans
    .aggregate<{ _id: string; calls: number; failures: number; host?: string }>([
      {
        $match: {
          ...envMatch(rule),
          upstream: true,
          ...(callName ? { name: callName } : {}),
          ts: { $gt: windowStart(now, windowMinutes), $lte: now },
        },
      },
      {
        $group: {
          _id: "$name",
          calls: { $sum: 1 },
          failures: { $sum: { $cond: [{ $or: [{ $eq: ["$ok", false] }, { $gte: ["$httpStatus", 500] }] }, 1, 0] } },
        },
      },
    ])
    .toArray();
  return rows
    .filter((r) => r.calls >= minCalls && (r.failures / r.calls) * 100 >= failurePercent)
    .sort((a, b) => b.failures / b.calls - a.failures / a.calls)
    .slice(0, 5)
    .map((r) => ({
      key: `upstream:${r._id}`,
      title: `Failing upstream call: ${r._id}`,
      lines: [
        `${r.failures} of ${r.calls} calls failed (${Math.round((r.failures / r.calls) * 100)}%) in the last ${windowMinutes} min${rule.env !== "all" ? ` (${rule.env})` : ""}.`,
      ],
      path: `/requests/call?${rangeQuery(rule)}&name=${encodeURIComponent(r._id)}`,
    }));
}
