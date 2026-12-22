import { getStore } from "./db";
import type { Presence } from "./ingest";

// Live visitors: who is on the site right now. Each open page has one small
// document (a random id per page load, nothing stored in the browser),
// refreshed by the script's ping every 60 seconds while the tab is visible,
// so a visitor with two tabs open counts twice. Documents expire 10 minutes
// after the last ping, so the collection stays the size of the current
// audience.

/** Seen within this window counts as "on the site now": one ping interval plus one missed ping. */
export const LIVE_WINDOW_MS = 2 * 60_000;

export async function recordPresence(items: Presence[]) {
  const latest = new Map<string, Presence>();
  for (const p of items) latest.set(`${p.app}|${p.env}|${p.id}`, p);
  const s = await getStore();
  const now = new Date();
  await s.presence.bulkWrite(
    [...latest.entries()].map(([_id, p]) => ({
      updateOne: {
        filter: { _id },
        update: { $set: { app: p.app, env: p.env, lastSeen: now, ...(p.route ? { route: p.route } : {}) } },
        upsert: true,
      },
    })),
    { ordered: false },
  );
}

export type LiveNow = Awaited<ReturnType<typeof getLiveNow>>;

export async function getLiveNow(env: string) {
  const s = await getStore();
  const match = { lastSeen: { $gte: new Date(Date.now() - LIVE_WINDOW_MS) }, ...(env !== "all" ? { env } : {}) };
  const [total, pages, apps] = await Promise.all([
    s.presence.countDocuments(match),
    s.presence
      .aggregate<{ _id: string | null; n: number }>([
        { $match: match },
        { $group: { _id: "$route", n: { $sum: 1 } } },
        { $sort: { n: -1 } },
        { $limit: 5 },
      ])
      .toArray(),
    s.presence
      .aggregate<{ _id: string; n: number }>([{ $match: match }, { $group: { _id: "$app", n: { $sum: 1 } } }, { $sort: { n: -1 } }])
      .toArray(),
  ]);
  return {
    total,
    pages: pages.map((p) => ({ route: p._id ?? "/", count: p.n })),
    apps: apps.map((a) => ({ app: a._id, count: a.n })),
    at: new Date().toISOString(),
  };
}
