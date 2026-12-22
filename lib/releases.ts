import { getStore } from "./db";
import { liveAt } from "./deploys";
import { errorTitle } from "./format";
import type { DeployDoc } from "./types";

// Release health: each release compared with the one before it in the same
// app and environment. Rates are per session (or per server request for apps
// that send no browser data), so a release with more traffic is not marked
// worse just for having more errors. The Releases page and the "Bad release"
// alert both use compareReleases, so they always agree.

export type ReleaseKey = { app: string; env: string; release: string };
const keyOf = (k: ReleaseKey) => `${k.app}\u0000${k.env}\u0000${k.release}`;

export type ReleaseStats = {
  sessions: number;
  pageViews: number;
  errors: number;
  /** Browser sessions that hit at least one error. */
  errorSessions: number;
  serverErrors: number;
  requests: number;
  failedRequests: number;
  newIssues: number;
  lcp: number | null;
  inp: number | null;
  cls: number | null;
};

const EMPTY: ReleaseStats = {
  sessions: 0,
  pageViews: 0,
  errors: 0,
  errorSessions: 0,
  serverErrors: 0,
  requests: 0,
  failedRequests: 0,
  newIssues: 0,
  lcp: null,
  inp: null,
  cls: null,
};

const p75 = (input: string) => ({ $percentile: { input, p: [0.75], method: "approximate" } });
const groupKey = { app: "$app", env: "$env", release: "$release" };

/** Stats for each release, over all retained data that carries it. */
export async function releaseStats(keys: ReleaseKey[]): Promise<Map<string, ReleaseStats>> {
  const out = new Map(keys.map((k) => [keyOf(k), { ...EMPTY }]));
  if (!keys.length) return out;
  const s = await getStore();
  const match = {
    app: { $in: [...new Set(keys.map((k) => k.app))] },
    env: { $in: [...new Set(keys.map((k) => k.env))] },
    release: { $in: [...new Set(keys.map((k) => k.release))] },
  };
  type Row = { _id: ReleaseKey };
  const [sessionRows, viewRows, errorRows, errorSessionRows, requestRows, issueRows, vitalRows] = await Promise.all([
    s.events
      .aggregate<Row & { n: number }>([
        { $match: { ...match, sessionId: { $exists: true } } },
        { $group: { _id: { ...groupKey, s: "$sessionId" } } },
        { $group: { _id: { app: "$_id.app", env: "$_id.env", release: "$_id.release" }, n: { $sum: 1 } } },
      ])
      .toArray(),
    s.events.aggregate<Row & { n: number }>([{ $match: { ...match, type: "pageview" } }, { $group: { _id: groupKey, n: { $sum: 1 } } }]).toArray(),
    s.errors
      .aggregate<Row & { n: number; server: number }>([
        { $match: match },
        { $group: { _id: groupKey, n: { $sum: 1 }, server: { $sum: { $cond: [{ $eq: ["$source", "server"] }, 1, 0] } } } },
      ])
      .toArray(),
    s.errors
      .aggregate<Row & { n: number }>([
        { $match: { ...match, sessionId: { $exists: true } } },
        { $group: { _id: { ...groupKey, s: "$sessionId" } } },
        { $group: { _id: { app: "$_id.app", env: "$_id.env", release: "$_id.release" }, n: { $sum: 1 } } },
      ])
      .toArray(),
    s.spans
      .aggregate<Row & { n: number; failed: number }>([
        { $match: { ...match, kind: "server" } },
        {
          $group: {
            _id: groupKey,
            n: { $sum: 1 },
            failed: { $sum: { $cond: [{ $or: [{ $eq: ["$ok", false] }, { $gte: ["$httpStatus", 500] }] }, 1, 0] } },
          },
        },
      ])
      .toArray(),
    s.issues
      .aggregate<{ _id: { app: string; env: string; release: string }; n: number }>([
        { $match: { app: match.app, env: match.env, firstRelease: match.release } },
        { $group: { _id: { app: "$app", env: "$env", release: "$firstRelease" }, n: { $sum: 1 } } },
      ])
      .toArray(),
    s.events
      .aggregate<{ _id: ReleaseKey & { name: string }; p75: number[] }>([
        { $match: { ...match, type: "vital", name: { $in: ["LCP", "INP", "CLS"] } } },
        { $group: { _id: { ...groupKey, name: "$name" }, p75: p75("$value") } },
      ])
      .toArray(),
  ]);

  const at = (k: ReleaseKey) => out.get(keyOf(k));
  for (const r of sessionRows) if (at(r._id)) at(r._id)!.sessions = r.n;
  for (const r of viewRows) if (at(r._id)) at(r._id)!.pageViews = r.n;
  for (const r of errorRows) if (at(r._id)) Object.assign(at(r._id)!, { errors: r.n, serverErrors: r.server });
  for (const r of errorSessionRows) if (at(r._id)) at(r._id)!.errorSessions = r.n;
  for (const r of requestRows) if (at(r._id)) Object.assign(at(r._id)!, { requests: r.n, failedRequests: r.failed });
  for (const r of issueRows) if (at(r._id)) at(r._id)!.newIssues = r.n;
  for (const r of vitalRows) {
    const row = at(r._id);
    const v = r.p75[0] ?? null;
    if (row && r._id.name === "LCP") row.lcp = v;
    if (row && r._id.name === "INP") row.inp = v;
    if (row && r._id.name === "CLS") row.cls = v;
  }
  return out;
}

export const RELEASE_DEFAULTS = { minSessions: 50, factor: 2, minRatePercent: 1, minNewIssues: 5, windowHours: 24 };
export type ReleaseParams = typeof RELEASE_DEFAULTS;

export type Verdict = "early" | "worse" | "better" | "same";

/** Badge text and style per verdict (badge classes in globals.css). */
export const VERDICTS: Record<Verdict, { label: string; className: string }> = {
  worse: { label: "Worse", className: "poor" },
  better: { label: "Better", className: "good" },
  same: { label: "Normal", className: "no-data" },
  early: { label: "Too early", className: "no-data" },
};

export type Comparison = {
  verdict: Verdict;
  /** "sessions": share of browser sessions with an error; "requests": server errors per request. */
  basis: "sessions" | "requests" | null;
  rate: number | null;
  previousRate: number | null;
  reasons: string[];
};

/** The release's error rate: per browser session when it has enough sessions, else per server request. */
function errorRate(stats: ReleaseStats, minVolume: number) {
  if (stats.sessions >= minVolume) return { basis: "sessions" as const, rate: stats.errorSessions / stats.sessions };
  if (stats.requests >= minVolume) return { basis: "requests" as const, rate: stats.serverErrors / stats.requests };
  return { basis: null, rate: null };
}

export const percent = (share: number | null) =>
  share === null ? "—" : `${(share * 100).toFixed(share * 100 < 10 ? 1 : 0)}%`;

/** Judges a release against the one before it. */
export function compareReleases(current: ReleaseStats, previous: ReleaseStats | null, params: Partial<ReleaseParams> = {}): Comparison {
  const p = { ...RELEASE_DEFAULTS, ...params };
  const cur = errorRate(current, p.minSessions);
  const prev = previous ? errorRate(previous, 1) : { basis: null, rate: null };
  // Compare like with like: a session rate is not comparable to a request rate.
  const previousRate = prev.basis === cur.basis ? prev.rate : null;
  const reasons: string[] = [];
  const unit = cur.basis === "requests" ? "of server requests had an error" : "of sessions had an error";

  if (p.minNewIssues > 0 && current.newIssues >= p.minNewIssues) {
    reasons.push(`${current.newIssues} new issues first seen in this release`);
  }
  if (cur.rate === null) {
    return { verdict: reasons.length ? "worse" : "early", basis: null, rate: null, previousRate: null, reasons };
  }
  if (cur.rate * 100 >= p.minRatePercent && (previousRate === null ? false : cur.rate >= p.factor * Math.max(previousRate, 0.0001))) {
    reasons.push(`${percent(cur.rate)} ${unit}, against ${percent(previousRate)} before (${(cur.rate / Math.max(previousRate!, 0.0001)).toFixed(1)}×)`);
  }
  const verdict: Verdict = reasons.length
    ? "worse"
    : previousRate !== null && previousRate > 0 && cur.rate <= previousRate / 1.5
      ? "better"
      : "same";
  return { verdict, basis: cur.basis, rate: cur.rate, previousRate, reasons };
}

export type ReleaseRow = {
  deploy: DeployDoc;
  previous: DeployDoc | null;
  stats: ReleaseStats;
  previousStats: ReleaseStats | null;
  comparison: Comparison;
};

/** The newest releases with their predecessor in the same app and environment. */
export async function releaseHealth(env: string, limit = 25): Promise<ReleaseRow[]> {
  const s = await getStore();
  const all = await s.deploys
    .find(env !== "all" ? { env } : {})
    .sort({ createdAt: -1 })
    .limit(500)
    .toArray();
  const live = all.filter((d) => liveAt(d)).sort((a, b) => liveAt(b)!.getTime() - liveAt(a)!.getTime());
  const rows = live.slice(0, limit).map((deploy) => ({
    deploy,
    previous: live.find((d) => d.app === deploy.app && d.env === deploy.env && liveAt(d)!.getTime() < liveAt(deploy)!.getTime()) ?? null,
  }));
  const stats = await releaseStats([...rows.map((r) => r.deploy), ...rows.flatMap((r) => (r.previous ? [r.previous] : []))]);
  return rows.map(({ deploy, previous }) => {
    const current = stats.get(keyOf(deploy))!;
    const previousStats = previous ? stats.get(keyOf(previous))! : null;
    return { deploy, previous, stats: current, previousStats, comparison: compareReleases(current, previousStats) };
  });
}

/** One release in detail: its comparison, the issues it introduced and those that got worse. */
export async function releaseDetail(key: ReleaseKey) {
  const s = await getStore();
  const deploy = await s.deploys.findOne(key);
  if (!deploy) return null;
  const at = liveAt(deploy);
  const previous = at
    ? ((
        await s.deploys
          .find({ app: key.app, env: key.env, release: { $ne: key.release } })
          .sort({ createdAt: -1 })
          .limit(200)
          .toArray()
      )
        .filter((d) => liveAt(d) && liveAt(d)!.getTime() < at.getTime())
        .sort((a, b) => liveAt(b)!.getTime() - liveAt(a)!.getTime())[0] ?? null)
    : null;
  const stats = await releaseStats(previous ? [key, previous] : [key]);
  const current = stats.get(keyOf(key))!;
  const previousStats = previous ? stats.get(keyOf(previous))! : null;

  const [newIssues, byIssue] = await Promise.all([
    s.issues
      .find({ app: key.app, env: key.env, firstRelease: key.release }, { projection: { title: 1, count: 1, source: 1, status: 1 } })
      .sort({ count: -1 })
      .limit(20)
      .toArray(),
    // Errors per issue in both releases, to find issues that got worse.
    s.errors
      .aggregate<{ _id: { fingerprint: string; release: string }; n: number; name?: string; message: string }>([
        { $match: { app: key.app, env: key.env, release: { $in: previous ? [key.release, previous.release] : [key.release] } } },
        { $group: { _id: { fingerprint: "$fingerprint", release: "$release" }, n: { $sum: 1 }, name: { $last: "$name" }, message: { $last: "$message" } } },
      ])
      .toArray(),
  ]);

  // Errors per 1,000 sessions (or requests) in each release.
  const volume = (st: ReleaseStats | null) => Math.max(1, st ? st.sessions || st.requests : 1);
  const perThousand = (n: number, st: ReleaseStats | null) => (n / volume(st)) * 1000;
  const fingerprints = new Map<string, { title: string; now: number; before: number }>();
  for (const r of byIssue) {
    const row = fingerprints.get(r._id.fingerprint) ?? { title: errorTitle(r.name, r.message), now: 0, before: 0 };
    if (r._id.release === key.release) row.now = r.n;
    else row.before = r.n;
    fingerprints.set(r._id.fingerprint, row);
  }
  const newSet = new Set(
    (await s.issues.find({ app: key.app, env: key.env, firstRelease: key.release }, { projection: { fingerprint: 1 } }).toArray()).map((i) => i.fingerprint),
  );
  const issueIds = new Map(
    (
      await s.issues
        .find({ app: key.app, env: key.env, fingerprint: { $in: [...fingerprints.keys()] } }, { projection: { fingerprint: 1 } })
        .toArray()
    ).map((i) => [i.fingerprint, i._id.toHexString()]),
  );
  const regressed = previous
    ? [...fingerprints.entries()]
        .filter(([fp, r]) => !newSet.has(fp) && r.now > 0 && perThousand(r.now, current) >= 2 * perThousand(r.before, previousStats) && r.now >= 3)
        .map(([fp, r]) => ({
          id: issueIds.get(fp),
          title: r.title,
          now: perThousand(r.now, current),
          before: perThousand(r.before, previousStats),
          count: r.now,
        }))
        .sort((a, b) => b.now - b.before - (a.now - a.before))
        .slice(0, 10)
    : [];

  return {
    deploy,
    previous,
    stats: current,
    previousStats,
    comparison: compareReleases(current, previousStats),
    newIssues: newIssues.map((i) => ({ id: i._id.toHexString(), title: i.title, count: i.count, source: i.source, status: i.status })),
    regressed,
    unit: current.sessions ? "sessions" : "requests",
  };
}

export const releaseHref = (k: ReleaseKey) =>
  `/releases/detail?${new URLSearchParams({ app: k.app, env: k.env, release: k.release })}`;

/** The newest release of each app and environment that went live within the window, for the alert. */
export async function recentReleases(env: string, windowHours: number, now: Date) {
  const s = await getStore();
  const since = new Date(now.getTime() - windowHours * 3600_000);
  const candidates = await s.deploys
    .find({ ...(env !== "all" ? { env } : {}), $or: [{ firstSeenAt: { $gte: since } }, { firstSeenAt: { $exists: false }, reportedAt: { $gte: since } }] })
    .toArray();
  return candidates;
}

