import { getStore } from "./db";
import type { Presence } from "./ingest";
import type { VitalName } from "./insights";
import { rate, type Rating } from "./overview";
import { DEVICES, type Device } from "./types";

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
        update: {
          $set: {
            app: p.app,
            env: p.env,
            lastSeen: now,
            ...(p.route ? { route: p.route } : {}),
            ...(p.device ? { device: p.device } : {}),
            ...(p.browser ? { browser: p.browser } : {}),
            ...(p.os ? { os: p.os } : {}),
            ...(p.country ? { country: p.country } : {}),
          },
        },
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
  const [total, pages, apps, devices, countries] = await Promise.all([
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
    countByDevice(match),
    // Pings from scripts or site routes that send no country are left out.
    s.presence
      .aggregate<{ _id: string; n: number }>([
        { $match: { ...match, country: { $type: "string" } } },
        { $group: { _id: "$country", n: { $sum: 1 } } },
        { $sort: { n: -1, _id: 1 } },
        { $limit: 5 },
      ])
      .toArray(),
  ]);
  return {
    total,
    pages: pages.map((p) => ({ route: p._id ?? "/", count: p.n })),
    apps: apps.map((a) => ({ app: a._id, count: a.n })),
    devices,
    countries: countries.map((c) => ({ country: c._id, count: c.n })),
    at: new Date().toISOString(),
  };
}

/** Live visitors per device type; pings from scripts older than 2.7 count as "unknown". */
async function countByDevice(match: object) {
  const s = await getStore();
  const rows = await s.presence.aggregate<{ _id: Device | null; n: number }>([{ $match: match }, { $group: { _id: "$device", n: { $sum: 1 } } }]).toArray();
  const counts = Object.fromEntries([...DEVICES, "unknown"].map((d) => [d, 0])) as Record<Device | "unknown", number>;
  for (const r of rows) counts[r._id && r._id in counts ? r._id : "unknown"] += r.n;
  return counts;
}

// Live performance per device: who is on the site now, and how fast the site
// was for each device type over the last few minutes. Vitals arrive when a
// visitor leaves or hides a page, so a short window would be mostly empty.
export const LIVE_PERF_WINDOW_MS = 15 * 60_000;

const LIVE_VITALS = ["LCP", "INP", "CLS"] as const satisfies readonly VitalName[];

const p75 = (input: unknown) => ({ $percentile: { input, p: [0.75], method: "approximate" } });
const first = (v: number[] | undefined) => (Array.isArray(v) && typeof v[0] === "number" ? v[0] : null);

export type LiveDeviceRow = {
  device: Device | "unknown";
  visitors: number;
  pageViews: number;
  errors: number;
  load: number | null;
  vitals: Record<(typeof LIVE_VITALS)[number], { p75: number | null; rating: Rating }>;
};

export type LiveDevices = Awaited<ReturnType<typeof getLiveDevices>>;

export async function getLiveDevices(env: string) {
  const s = await getStore();
  const now = Date.now();
  const envMatch = env !== "all" ? { env } : {};
  const recent = { ts: { $gte: new Date(now - LIVE_PERF_WINDOW_MS) }, ...envMatch };
  const device = { $ifNull: ["$device", "unknown"] };
  const [visitors, eventRows, errorRows, browsers] = await Promise.all([
    countByDevice({ lastSeen: { $gte: new Date(now - LIVE_WINDOW_MS) }, ...envMatch }),
    // One pass over the window's page views, page loads and the three vitals.
    s.events
      .aggregate<{ _id: { device: string; type: string; name?: string }; n: number; p75: number[] }>([
        { $match: { ...recent, type: { $in: ["pageview", "pageload", "vital"] }, $or: [{ type: { $ne: "vital" } }, { name: { $in: LIVE_VITALS } }] } },
        {
          $group: {
            _id: { device, type: "$type", name: "$name" },
            n: { $sum: 1 },
            p75: p75({ $ifNull: ["$durationMs", "$value"] }),
          },
        },
      ])
      .toArray(),
    s.errors
      .aggregate<{ _id: string; n: number }>([{ $match: { ...recent, source: "browser" } }, { $group: { _id: device, n: { $sum: 1 } } }])
      .toArray(),
    s.presence
      .aggregate<{ _id: { browser: string | null; os: string | null }; n: number }>([
        { $match: { lastSeen: { $gte: new Date(now - LIVE_WINDOW_MS) }, ...envMatch } },
        { $group: { _id: { browser: "$browser", os: "$os" }, n: { $sum: 1 } } },
        { $sort: { n: -1 } },
        { $limit: 5 },
      ])
      .toArray(),
  ]);

  const rows: LiveDeviceRow[] = ([...DEVICES, "unknown"] as const).map((d) => {
    const of = (type: string, name?: string) => eventRows.find((r) => r._id.device === d && r._id.type === type && (name === undefined || r._id.name === name));
    return {
      device: d,
      visitors: visitors[d],
      pageViews: of("pageview")?.n ?? 0,
      errors: errorRows.find((r) => r._id === d)?.n ?? 0,
      load: first(of("pageload")?.p75),
      vitals: Object.fromEntries(
        LIVE_VITALS.map((name) => {
          const value = first(of("vital", name)?.p75);
          return [name, { p75: value, rating: rate(name, value) }];
        }),
      ) as LiveDeviceRow["vitals"],
    };
  });
  return {
    // "unknown" is listed only while older scripts are still sending.
    devices: rows.filter((r) => r.device !== "unknown" || r.visitors || r.pageViews || r.errors),
    browsers: browsers.map((b) => ({ browser: b._id.browser ?? "Unknown", os: b._id.os ?? "Unknown", count: b.n })),
    windowMinutes: LIVE_PERF_WINDOW_MS / 60_000,
    at: new Date(now).toISOString(),
  };
}
