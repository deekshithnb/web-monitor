import { getStore } from "./db";
import { firstParam, matchFilters, parseFilters, type Filters } from "./filters";
import { VITAL_NAMES, type VitalName } from "./insights";
import { rate, type Rating } from "./overview";
import { timeline, type Series } from "./timeline";
import { DEVICES, type Device } from "./types";

// The Devices page: which devices, browsers and operating systems visitors
// use, and how fast the site is on each. Page views, page loads and vitals
// carry the device since browser script 2.7; older page views only have a
// browser and OS, so their device is taken from the OS (iOS and Android are
// counted as mobile).

const TOP = 10;

type SearchParams = Record<string, string | string[] | undefined>;

export type DeviceKey = Device | "unknown";
export type DeviceParams = { filters: Filters; device: Device | "all" };

export function parseDeviceParams(params: SearchParams): DeviceParams {
  const device = firstParam(params.device);
  return { filters: parseFilters(params), device: (DEVICES as readonly string[]).includes(device ?? "") ? (device as Device) : "all" };
}

const p75Of = (input: unknown) => ({ $percentile: { input, p: [0.75], method: "approximate" } });
const firstValue = (v: unknown) => (Array.isArray(v) && typeof v[0] === "number" ? v[0] : null);

// Page views stored before 2.7 kept browser and OS under `data`.
const BROWSER = { $ifNull: ["$browser", "$data.browser"] };
const OS = { $ifNull: ["$os", "$data.os"] };
const DEVICE = {
  $ifNull: [
    "$device",
    {
      $switch: {
        branches: [
          { case: { $in: [OS, ["iOS", "Android"]] }, then: "mobile" },
          { case: { $eq: [{ $type: OS }, "string"] }, then: "desktop" },
        ],
        default: "unknown",
      },
    },
  ],
};

/** "Chrome 131" (older page views and errors) as family and version. */
export function splitBrowser(text: string | null | undefined, version?: string | null) {
  if (!text) return { family: "Unknown", version: version ?? undefined };
  if (version) return { family: text, version };
  const m = /^(.+?) (\d{1,4})$/.exec(text);
  return m ? { family: m[1], version: m[2] } : { family: text, version: undefined };
}

export type VitalCell = { p75: number; samples: number; rating: Rating };

export type DeviceRow = {
  device: DeviceKey;
  views: number;
  share: number;
  /** Full page loads that started a visit (not reloads or back/forward). */
  visits: number;
  load: number | null;
  vitals: Partial<Record<VitalName, VitalCell>>;
  errors: number;
};

export type GroupRow = { name: string; views: number; share: number; load: number | null; lcp: VitalCell | null; errors: number };

export type Devices = Awaited<ReturnType<typeof getDevices>>;

export async function getDevices(p: DeviceParams) {
  const s = await getStore();
  const match = matchFilters(p.filters);
  // The browser and OS tables follow the device filter; the device table always compares all of them.
  const deviceMatch = p.device !== "all" ? { device: p.device } : {};
  const { step, times, bucket, series } = timeline(p.filters);

  type Key = { device: DeviceKey; browser: string | null; version: string | null; os: string | null; osVersion: string | null };
  const [viewRows, loadFacets, vitalFacets, errorFacets, trendRows] = await Promise.all([
    s.events
      .aggregate<{ _id: Key; n: number }>([
        { $match: { ...match, type: "pageview" } },
        { $group: { _id: { device: DEVICE, browser: BROWSER, version: "$browserVersion", os: OS, osVersion: "$osVersion" }, n: { $sum: 1 } } },
      ])
      .toArray(),
    s.events
      .aggregate<{
        byDevice: { _id: DeviceKey; p75: number[]; visits: number }[];
        byBrowser: { _id: string | null; p75: number[] }[];
        byOs: { _id: string | null; p75: number[] }[];
      }>([
        { $match: { ...match, type: "pageload" } },
        {
          $facet: {
            byDevice: [
              {
                $group: {
                  _id: DEVICE,
                  p75: p75Of("$durationMs"),
                  visits: { $sum: { $cond: [{ $in: [{ $ifNull: ["$data.navigationType", "navigate"] }, ["navigate", "prerender"]] }, 1, 0] } },
                },
              },
            ],
            byBrowser: [{ $match: deviceMatch }, { $group: { _id: "$browser", p75: p75Of("$durationMs") } }],
            byOs: [{ $match: deviceMatch }, { $group: { _id: "$os", p75: p75Of("$durationMs") } }],
          },
        },
      ])
      .toArray(),
    s.events
      .aggregate<{
        byDevice: { _id: { device: DeviceKey; name: VitalName }; p75: number[]; n: number }[];
        byBrowser: { _id: string | null; p75: number[]; n: number }[];
        byOs: { _id: string | null; p75: number[]; n: number }[];
      }>([
        { $match: { ...match, type: "vital", name: { $in: VITAL_NAMES } } },
        {
          $facet: {
            byDevice: [{ $group: { _id: { device: DEVICE, name: "$name" }, p75: p75Of("$value"), n: { $sum: 1 } } }],
            byBrowser: [{ $match: { ...deviceMatch, name: "LCP" } }, { $group: { _id: "$browser", p75: p75Of("$value"), n: { $sum: 1 } } }],
            byOs: [{ $match: { ...deviceMatch, name: "LCP" } }, { $group: { _id: "$os", p75: p75Of("$value"), n: { $sum: 1 } } }],
          },
        },
      ])
      .toArray(),
    s.errors
      .aggregate<{
        byDevice: { _id: DeviceKey; n: number }[];
        byBrowser: { _id: string | null; n: number }[];
        byOs: { _id: string | null; n: number }[];
      }>([
        { $match: { ...match, source: "browser" } },
        {
          $facet: {
            byDevice: [{ $group: { _id: { $ifNull: ["$device", "unknown"] }, n: { $sum: 1 } } }],
            byBrowser: [{ $match: deviceMatch }, { $group: { _id: "$browser", n: { $sum: 1 } } }],
            byOs: [{ $match: deviceMatch }, { $group: { _id: "$os", n: { $sum: 1 } } }],
          },
        },
      ])
      .toArray(),
    s.events
      .aggregate<{ _id: { t: number; device: DeviceKey }; n: number }>([
        { $match: { ...match, type: "pageview" } },
        { $group: { _id: { t: bucket, device: DEVICE }, n: { $sum: 1 } } },
      ])
      .toArray(),
  ]);
  const loads = loadFacets[0] ?? { byDevice: [], byBrowser: [], byOs: [] };
  const vitals = vitalFacets[0] ?? { byDevice: [], byBrowser: [], byOs: [] };
  const errors = errorFacets[0] ?? { byDevice: [], byBrowser: [], byOs: [] };

  // Devices
  const allViews = viewRows.reduce((a, r) => a + r.n, 0);
  const deviceRows: DeviceRow[] = ([...DEVICES, "unknown"] as DeviceKey[]).map((device) => {
    const views = viewRows.filter((r) => r._id.device === device).reduce((a, r) => a + r.n, 0);
    const load = loads.byDevice.find((r) => r._id === device);
    const cells: Partial<Record<VitalName, VitalCell>> = {};
    for (const v of vitals.byDevice) {
      const value = firstValue(v.p75);
      if (v._id.device === device && value !== null) cells[v._id.name] = { p75: value, samples: v.n, rating: rate(v._id.name, value) };
    }
    return {
      device,
      views,
      share: allViews ? views / allViews : 0,
      visits: load?.visits ?? 0,
      load: firstValue(load?.p75),
      vitals: cells,
      errors: errors.byDevice.find((r) => r._id === device)?.n ?? 0,
    };
  });

  // Browsers and operating systems, within the device filter
  const views = p.device === "all" ? viewRows : viewRows.filter((r) => r._id.device === p.device);
  const total = views.reduce((a, r) => a + r.n, 0);
  const tally = (key: (r: (typeof views)[number]) => string) => {
    const counts = new Map<string, number>();
    for (const r of views) counts.set(key(r), (counts.get(key(r)) ?? 0) + r.n);
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  };
  const browserOf = (r: (typeof views)[number]) => splitBrowser(r._id.browser, r._id.version);
  const osName = (r: (typeof views)[number]) => r._id.os ?? "Unknown";

  const errorsByBrowser = new Map<string, number>();
  for (const e of errors.byBrowser) {
    const family = splitBrowser(e._id).family;
    errorsByBrowser.set(family, (errorsByBrowser.get(family) ?? 0) + e.n);
  }
  const lcpCell = (row?: { p75: number[]; n: number }): VitalCell | null => {
    const value = firstValue(row?.p75);
    return value === null ? null : { p75: value, samples: row!.n, rating: rate("LCP", value) };
  };
  const group = (
    entries: [string, number][],
    loadRows: { _id: string | null; p75: number[] }[],
    lcpRows: { _id: string | null; p75: number[]; n: number }[],
    errorCount: (name: string) => number,
  ): GroupRow[] =>
    entries.slice(0, TOP).map(([name, n]) => ({
      name,
      views: n,
      share: total ? n / total : 0,
      load: firstValue(loadRows.find((r) => (r._id ?? "Unknown") === name)?.p75),
      lcp: lcpCell(lcpRows.find((r) => (r._id ?? "Unknown") === name)),
      errors: errorCount(name),
    }));

  const versioned = (name: string, version?: string | null) => (version ? `${name} ${version}` : name);

  return {
    device: p.device,
    totals: { views: allViews, visits: deviceRows.reduce((a, r) => a + r.visits, 0) },
    // Mobile, tablet and desktop always; "unknown" only for data the device cannot be told for.
    devices: deviceRows.filter((r) => r.device !== "unknown" || r.views || r.errors || r.visits),
    browsers: group(tally((r) => browserOf(r).family), loads.byBrowser, vitals.byBrowser, (name) => errorsByBrowser.get(name) ?? 0),
    browserVersions: tally((r) => versioned(browserOf(r).family, browserOf(r).version))
      .slice(0, TOP)
      .map(([name, n]) => ({ name, views: n })),
    os: group(tally(osName), loads.byOs, vitals.byOs, (name) => errors.byOs.find((r) => (r._id ?? "Unknown") === name)?.n ?? 0),
    osVersions: tally((r) => versioned(osName(r), r._id.osVersion))
      .slice(0, TOP)
      .map(([name, n]) => ({ name, views: n })),
    trend: {
      times,
      stepMs: step,
      series: ([...DEVICES, "unknown"] as DeviceKey[])
        .map((device): Series => series(DEVICE_LABEL[device], trendRows.filter((r) => r._id.device === device).map((r) => ({ t: r._id.t, v: r.n }))))
        .filter((x) => x.values.some((v) => v)),
    },
  };
}

export const DEVICE_LABEL: Record<DeviceKey, string> = { mobile: "Mobile", tablet: "Tablet", desktop: "Desktop", unknown: "Unknown" };
