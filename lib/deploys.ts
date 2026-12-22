import type { Filter } from "mongodb";
import { getStore } from "./db";
import type { DeployDoc } from "./types";

// Deploys: one document per app, environment and release. They come from two
// places, so they work on any hosting:
//   - ingest: the first item carrying a new release marks when it went live;
//   - POST /api/deploys (scripts/mark-deploy.mjs in a pipeline): commit,
//     branch, author and a link.

/** Releases this server process has already recorded, so ingest writes only for new ones. */
const seen = new Set<string>();
const SEEN_LIMIT = 5000;

/** Records the first arrival of each new release in a batch. Cheap: one upsert per release per process. */
export async function recordReleasesSeen(items: { app: string; env: string; release?: string }[]) {
  const fresh = new Map<string, { app: string; env: string; release: string }>();
  for (const { app, env, release } of items) {
    if (!release) continue;
    const key = `${app}\u0000${env}\u0000${release}`;
    if (!seen.has(key)) fresh.set(key, { app, env, release });
  }
  if (!fresh.size) return;
  const s = await getStore();
  await s.deploys.bulkWrite(
    [...fresh.values()].map((d) => ({
      updateOne: {
        filter: d,
        // A deploy reported by a pipeline first gets its live time here.
        update: [
          {
            $set: {
              firstSeenAt: { $ifNull: ["$firstSeenAt", "$$NOW"] },
              createdAt: { $ifNull: ["$createdAt", "$$NOW"] },
            },
          },
        ],
        upsert: true,
      },
    })),
    { ordered: false },
  );
  if (seen.size > SEEN_LIMIT) seen.clear();
  for (const key of fresh.keys()) seen.add(key);
}

export type DeployInput = Pick<DeployDoc, "app" | "env" | "release"> &
  Partial<Pick<DeployDoc, "commit" | "branch" | "url" | "deployedBy" | "provider" | "notes">>;

const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);

/** Reads a deploy report; returns an error message for a bad one. */
export function parseDeployInput(body: unknown): DeployInput | string {
  if (!body || typeof body !== "object") return "Body must be a JSON object";
  const b = body as Record<string, unknown>;
  const app = text(b.app ?? b.appId, 100);
  const env = text(b.env, 50);
  const release = text(b.release, 100);
  if (!app || !env || !release) return "app, env and release are required";
  const url = text(b.url, 500);
  if (url && !/^https:\/\//.test(url)) return "url must start with https://";
  return {
    app,
    env,
    release,
    commit: text(b.commit, 64),
    branch: text(b.branch, 200),
    url,
    deployedBy: text(b.deployedBy, 100),
    provider: text(b.provider, 50),
    notes: text(b.notes, 500),
  };
}

export async function saveReportedDeploy(input: DeployInput) {
  const s = await getStore();
  const { app, env, release, ...details } = input;
  const set = Object.fromEntries(Object.entries(details).filter(([, v]) => v !== undefined));
  await s.deploys.updateOne(
    { app, env, release },
    { $set: { ...set, reportedAt: new Date() }, $setOnInsert: { createdAt: new Date() } },
    { upsert: true },
  );
}

/** When the release went live: first real traffic, or the pipeline report before any traffic. */
export const liveAt = (d: Pick<DeployDoc, "firstSeenAt" | "reportedAt">) => d.firstSeenAt ?? d.reportedAt;

/** Deploys in a time range, oldest first, for chart markers. */
export async function deploysBetween(from: Date, to: Date, env: string) {
  const s = await getStore();
  const inRange = { $gte: from, $lte: to };
  const filter: Filter<DeployDoc> = {
    ...(env !== "all" ? { env } : {}),
    $or: [{ firstSeenAt: inRange }, { firstSeenAt: { $exists: false }, reportedAt: inRange }],
  };
  const rows = await s.deploys.find(filter).limit(200).toArray();
  return rows.sort((a, b) => liveAt(a)!.getTime() - liveAt(b)!.getTime());
}

/** Latest releases per app and environment, newest first. */
export async function latestDeploys(env: string, limit: number) {
  const s = await getStore();
  const rows = await s.deploys
    .find(env !== "all" ? { env } : {})
    .sort({ firstSeenAt: -1, reportedAt: -1 })
    .limit(limit * 3)
    .toArray();
  return rows.sort((a, b) => (liveAt(b)?.getTime() ?? 0) - (liveAt(a)?.getTime() ?? 0)).slice(0, limit);
}

/** The release that went live before this one in the same app and environment. */
export async function previousDeploy(d: DeployDoc) {
  const at = liveAt(d);
  if (!at) return null;
  const s = await getStore();
  const candidates = await s.deploys
    .find({ app: d.app, env: d.env, release: { $ne: d.release } })
    .sort({ firstSeenAt: -1 })
    .limit(50)
    .toArray();
  return (
    candidates
      .filter((c) => (liveAt(c)?.getTime() ?? Infinity) < at.getTime())
      .sort((a, b) => liveAt(b)!.getTime() - liveAt(a)!.getTime())[0] ?? null
  );
}

export async function getDeploy(app: string, env: string, release: string) {
  const s = await getStore();
  return s.deploys.findOne({ app, env, release });
}

/** Chart markers for the deploys in a range (all pages with timelines use these). */
export async function deployMarkers(filters: { from: Date; to: Date; env: string; release: string }) {
  const rows = await deploysBetween(filters.from, filters.to, filters.env);
  const apps = new Set(rows.map((d) => d.app));
  return rows
    .filter((d) => filters.release === "all" || d.release === filters.release)
    .map((d) => ({ t: liveAt(d)!.getTime(), label: apps.size > 1 ? `${d.release} (${d.app})` : d.release }));
}
