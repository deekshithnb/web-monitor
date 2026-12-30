import { getStore } from "./db";
import type { Filters } from "./filters";
import { formatMs, formatPercent } from "./format";
import { getIngestStatus } from "./ingest-status";
import { featureOff, readRollups } from "./rollups";
import { timeline } from "./timeline";
import type { HealthSampleDoc } from "./types";

// Server health (package 2.0+, health.ts): memory, event-loop delay, CPU and
// cold starts of the site's server, the monitoring's own figures, a leak
// check, and a verdict that tells "our server is struggling" apart from
// "the backend services are slow". Raw samples cover the last 7 days; the
// charts read them in time buckets.

const MB = 1024 * 1024;
const RECENT_MS = 15 * 60_000;

/** Rules for the leak check: enough samples, long enough, steady growth. */
const LEAK = { minSamples: 12, minMinutes: 30, minGrowthBytes: 64 * MB, minSlopeBytesPerMin: 0.5 * MB, minR2: 0.7, windowMs: 6 * 3600_000 };

export type LeakSuspicion = { inst: string; growthMB: number; minutes: number; mbPerHour: number };

/** A steady rise in heap use on one instance, by least squares; null without enough evidence. */
export function leakSuspicion(samples: Pick<HealthSampleDoc, "ts" | "heap" | "inst">[]): LeakSuspicion | null {
  const points = samples.filter((s) => typeof s.heap === "number").map((s) => [s.ts.getTime() / 60_000, s.heap!] as const);
  if (points.length < LEAK.minSamples) return null;
  const minutes = points.at(-1)![0] - points[0][0];
  if (minutes < LEAK.minMinutes) return null;
  const n = points.length;
  const mx = points.reduce((a, p) => a + p[0], 0) / n;
  const my = points.reduce((a, p) => a + p[1], 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (const [x, y] of points) {
    sxy += (x - mx) * (y - my);
    sxx += (x - mx) ** 2;
    syy += (y - my) ** 2;
  }
  if (!sxx || !syy) return null;
  const slope = sxy / sxx;
  const r2 = (sxy * sxy) / (sxx * syy);
  const growth = slope * minutes;
  if (slope < LEAK.minSlopeBytesPerMin || growth < LEAK.minGrowthBytes || r2 < LEAK.minR2) return null;
  return { inst: samples[0].inst, growthMB: Math.round(growth / MB), minutes: Math.round(minutes), mbPerHour: Math.round((slope * 60) / MB) };
}

export type Finding = { tone: "good" | "warn" | "poor"; title: string; what: string; why: string; fix: string };

type VerdictInput = {
  samples: number;
  eld99Avg: number | null;
  eld99Max: number | null;
  cpuAvg: number | null;
  coldShare: number | null;
  upstreamP75: number | null;
  upstreamFailShare: number | null;
};

/** Whether slowness comes from our server, the backend services or cold starts. */
export function healthVerdict(v: VerdictInput): Finding[] {
  if (!v.samples) return [];
  const out: Finding[] = [];
  const struggling = (v.eld99Avg ?? 0) > 100 || (v.eld99Max ?? 0) > 250 || (v.cpuAvg ?? 0) > 0.8;
  if (struggling) {
    out.push({
      tone: "poor",
      title: "Our server is struggling",
      what: `Event-loop delay reaches ${formatMs(Math.round(v.eld99Max ?? v.eld99Avg ?? 0))}${v.cpuAvg !== null ? ` and CPU averages ${formatPercent(v.cpuAvg)}` : ""}.`,
      why: "While the server's JavaScript is busy, every other request waits in line, so all pages slow down at once.",
      fix: "Find heavy synchronous work in server code (large JSON transforms, loops over big lists, image or PDF work) on the Traces page, move it out of the request, cache its result, or give the server more CPU.",
    });
  }
  if ((v.upstreamP75 ?? 0) > 800 || (v.upstreamFailShare ?? 0) > 0.05) {
    out.push({
      tone: struggling ? "warn" : "poor",
      title: "The backend services are slow",
      what: `Calls to other services (Magento, GraphQL) take ${formatMs(Math.round(v.upstreamP75 ?? 0))} for most requests${v.upstreamFailShare ? `, and ${formatPercent(v.upstreamFailShare)} fail` : ""}.`,
      why: "Pages wait for these calls before they can be sent, so a slow backend makes a healthy server look slow.",
      fix: "Cache backend answers that are the same for every visitor (see Served from cache on Requests), run independent calls in parallel, and stream slow parts with Suspense.",
    });
  }
  if ((v.coldShare ?? 0) > 0.1) {
    out.push({
      tone: "warn",
      title: "Cold starts slow down some requests",
      what: `${formatPercent(v.coldShare!)} of page requests were the first on a newly started server instance.`,
      why: "A new instance loads code and opens connections before it can answer, adding seconds to those requests.",
      fix: "Keep instances warm (a scheduled request every few minutes, or minimum instances where the host offers it), and reduce what loads at startup.",
    });
  }
  if (!out.length) {
    out.push({
      tone: "good",
      title: "The server looks healthy",
      what: "Event-loop delay, CPU and backend calls are within normal limits.",
      why: "When pages are slow, look at caching (Performance → Caching and page size) rather than server capacity.",
      fix: "Nothing to change on the server.",
    });
  }
  return out;
}

export async function getServerHealth(filters: Filters) {
  if (featureOff("health")) return { off: true as const };
  const s = await getStore();
  const envMatch = filters.env !== "all" ? { env: filters.env } : {};
  const range = { ts: { $gte: filters.from, $lte: filters.to }, ...envMatch };
  const { step, times, bucket, series } = timeline(filters);

  const [summaryRows, chartRows, recent, leakRows, upstreamRows, routeRollups, ingest] = await Promise.all([
    s.healthSamples
      .aggregate<{ samples: number; instances: string[]; cold: number; rss: number; rssMax: number; heap: number; heapMax: number; eld99: number | null; eld99Max: number | null; cpu: number | null; cpuMax: number | null; sendMs: number | null; queuedMax: number; drop: Record<string, number>[]; sampleRate: number | null }>([
        { $match: range },
        {
          $group: {
            _id: null,
            samples: { $sum: 1 },
            instances: { $addToSet: "$inst" },
            cold: { $sum: { $cond: ["$cold", 1, 0] } },
            rss: { $avg: "$rss" },
            rssMax: { $max: "$rss" },
            heap: { $avg: "$heap" },
            heapMax: { $max: "$heap" },
            eld99: { $avg: "$eld99" },
            eld99Max: { $max: "$eld99" },
            cpu: { $avg: "$cpu" },
            cpuMax: { $max: "$cpu" },
            sendMs: { $avg: "$sendMs" },
            queuedMax: { $max: "$queued" },
            drop: { $push: "$drop" },
            sampleRate: { $last: "$sampleRate" },
          },
        },
        { $set: { instances: { $slice: ["$instances", 1000] } } },
      ])
      .toArray(),
    s.healthSamples
      .aggregate<{ _id: number; rss: number; heap: number; eld99: number | null; cpu: number | null }>([
        { $match: range },
        { $group: { _id: bucket, rss: { $avg: "$rss" }, heap: { $avg: "$heap" }, eld99: { $max: "$eld99" }, cpu: { $avg: "$cpu" } } },
      ])
      .toArray(),
    s.healthSamples.distinct("inst", { ts: { $gte: new Date(Date.now() - RECENT_MS) }, ...envMatch }),
    s.healthSamples
      .find({ ts: { $gte: new Date(Date.now() - LEAK.windowMs) }, ...envMatch }, { projection: { ts: 1, heap: 1, inst: 1 } })
      .sort({ ts: 1 })
      .limit(20_000)
      .toArray(),
    s.spans
      .aggregate<{ p75: number[]; calls: number; failed: number }>([
        { $match: { ts: { $gte: filters.from, $lte: filters.to }, ...envMatch, upstream: true } },
        {
          $group: {
            _id: null,
            p75: { $percentile: { input: "$durationMs", p: [0.75], method: "approximate" } },
            calls: { $sum: 1 },
            failed: { $sum: { $cond: [{ $or: [{ $eq: ["$ok", false] }, { $gte: ["$httpStatus", 500] }] }, 1, 0] } },
          },
        },
      ])
      .toArray(),
    readRollups("route", filters),
    getIngestStatus(),
  ]);

  const sum = summaryRows[0];
  const requests = routeRollups.docs.reduce((a, d) => a + d.n, 0);
  const coldRequests = routeRollups.docs.reduce((a, d) => a + Number(d.cold ?? 0), 0);
  const upstream = upstreamRows[0];
  const drops: Record<string, number> = {};
  for (const d of sum?.drop ?? []) for (const [k, n] of Object.entries(d ?? {})) drops[k] = (drops[k] ?? 0) + n;

  // Per instance, the leak check needs its own series.
  const byInstance = new Map<string, typeof leakRows>();
  for (const r of leakRows) {
    const list = byInstance.get(r.inst) ?? [];
    list.push(r);
    byInstance.set(r.inst, list);
  }
  const leaks = [...byInstance.values()].map(leakSuspicion).filter((l): l is LeakSuspicion => l !== null);

  const verdict = healthVerdict({
    samples: sum?.samples ?? 0,
    eld99Avg: sum?.eld99 ?? null,
    eld99Max: sum?.eld99Max ?? null,
    cpuAvg: sum?.cpu ?? null,
    coldShare: requests ? coldRequests / requests : null,
    upstreamP75: upstream?.p75?.[0] ?? null,
    upstreamFailShare: upstream?.calls ? upstream.failed / upstream.calls : null,
  });

  const pick = (f: "rss" | "heap" | "eld99" | "cpu", scale = 1) =>
    chartRows.map((r) => ({ t: r._id, v: r[f] === null || r[f] === undefined ? null : Math.round((r[f]! / scale) * 10) / 10 }));

  return {
    off: false as const,
    samples: sum?.samples ?? 0,
    instancesInRange: sum?.instances.length ?? 0,
    instancesNow: recent.length,
    coldStarts: sum?.cold ?? 0,
    coldShare: requests ? coldRequests / requests : null,
    memory: { rss: sum?.rss ?? null, rssMax: sum?.rssMax ?? null, heap: sum?.heap ?? null, heapMax: sum?.heapMax ?? null },
    eld: { p99Avg: sum?.eld99 ?? null, p99Max: sum?.eld99Max ?? null },
    cpu: { avg: sum?.cpu ?? null, max: sum?.cpuMax ?? null },
    upstream: { p75: upstream?.p75?.[0] ?? null, calls: upstream?.calls ?? 0, failed: upstream?.failed ?? 0 },
    verdict,
    leaks,
    monitoring: {
      drops,
      sendMs: sum?.sendMs ?? null,
      queuedMax: sum?.queuedMax ?? 0,
      sampleRate: sum?.sampleRate ?? null,
      intake: {
        duplicate: ingest["duplicate-batch"]?.count ?? 0,
        limited: ingest["limited-names"]?.count ?? 0,
        invalid: ingest["invalid-items"]?.count ?? 0,
        featureOff: ingest["feature-off"]?.count ?? 0,
      },
    },
    chart: {
      times,
      stepMs: step,
      memory: [series("RSS (MB)", pick("rss", MB), null), series("Heap used (MB)", pick("heap", MB), null)],
      eld: series("Event-loop delay p99 (ms)", pick("eld99"), null),
      cpu: series("CPU (%)", chartRows.map((r) => ({ t: r._id, v: r.cpu === null || r.cpu === undefined ? null : Math.round(r.cpu * 1000) / 10 })), null),
    },
  };
}

export type ServerHealth = Awaited<ReturnType<typeof getServerHealth>>;
