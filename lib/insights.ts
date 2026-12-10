import { errorTitle } from "./format";
import type { Overview } from "./overview";

// Health score and suggestions, carried over from the prototype summary.

export const THRESHOLDS = {
  LCP: [2500, 4000],
  CLS: [0.1, 0.25],
  INP: [200, 500],
  FCP: [1800, 3000],
  TTFB: [800, 1800],
} as const;

export type VitalName = keyof typeof THRESHOLDS;
export const VITAL_NAMES = Object.keys(THRESHOLDS) as VitalName[];

// An upstream call slower than this (p75) gets a suggestion.
const SLOW_UPSTREAM_MS = 1000;

const PENALTY = { warn: { LCP: 12, CLS: 10, INP: 12 }, poor: { LCP: 25, CLS: 20, INP: 25 } } as const;

export function healthScore(o: Overview) {
  let score = 100;
  for (const name of ["LCP", "CLS", "INP"] as const) {
    const { rating } = o.vitals[name];
    if (rating === "warn" || rating === "poor") score -= PENALTY[rating][name];
  }
  if (o.blockingMs > 200) score -= Math.min(15, Math.floor(o.blockingMs / 100) * 3);
  score -= Math.min(20, o.errorsBySource.browser * 4);
  score -= Math.min(10, o.failedNetworkCount * 2);
  score -= Math.min(15, o.errorsBySource.server * 3);
  score -= Math.min(10, o.upstreamFailures * 2);
  return Math.max(0, score);
}

export type Suggestion = { area: string; title: string; fix: string };

export function suggestions(o: Overview): Suggestion[] {
  const out: Suggestion[] = [];
  const { CLS, LCP, INP } = o.vitals;

  if (CLS.p75 !== null && CLS.p75 > THRESHOLDS.CLS[0]) {
    out.push({
      area: "CLS",
      title: `Layout shift (${CLS.p75.toFixed(3)}) on ${o.attribution.cls || "a dynamic element"}`,
      fix: "Set explicit width/height or CSS aspect-ratio on images and containers, and use next/font.",
    });
  }
  if (LCP.p75 !== null && LCP.p75 > THRESHOLDS.LCP[0]) {
    out.push({
      area: "LCP",
      title: `Slow LCP (${Math.round(LCP.p75)} ms) on ${o.attribution.lcp || "the hero element"}`,
      fix: "Add priority to above-the-fold next/image elements and defer non-critical scripts.",
    });
  }
  if ((INP.p75 !== null && INP.p75 > THRESHOLDS.INP[0]) || o.blockingMs > 200) {
    out.push({
      area: "Responsiveness (INP / long tasks)",
      title: `Main thread blocked for ${o.blockingMs} ms across ${o.longTasks} long tasks`,
      fix: "Code-split heavy components with next/dynamic or React.lazy().",
    });
  }
  const latestBrowser = o.recentErrors.find((e) => e.source === "browser");
  if (o.errorsBySource.browser > 0) {
    out.push({
      area: "Browser errors",
      title: `${o.errorsBySource.browser} browser error(s) captured`,
      fix: `Wrap unstable parts in an error boundary. Latest: "${latestBrowser ? errorTitle(latestBrowser.name, latestBrowser.message) : "see Recent errors"}".`,
    });
  }
  if (o.failedNetworkCount > 0) {
    out.push({
      area: "Network",
      title: `${o.failedNetworkCount} failed browser request(s)`,
      fix: `Inspect ${o.recentFailedNetwork[0]?.name ?? "the failing endpoint"} and add retry or fallback UI.`,
    });
  }
  const latestServer = o.recentErrors.find((e) => e.source === "server");
  if (o.errorsBySource.server > 0) {
    out.push({
      area: "Server errors",
      title: `${o.errorsBySource.server} server error(s) while rendering or handling requests`,
      fix: `Latest on ${latestServer?.route ?? "an unknown route"}: "${latestServer?.message ?? ""}". Check its stack in Recent errors.`,
    });
  }
  const slowest = o.upstream.find((u) => u.p75 > SLOW_UPSTREAM_MS);
  if (slowest) {
    out.push({
      area: "Upstream (Magento / APIs)",
      title: `Slow upstream call "${slowest.name}" (p75 ${slowest.p75} ms over ${slowest.calls} calls)`,
      fix: "Cache the result, request fewer fields, or move the call out of the critical render path.",
    });
  }
  if (o.upstreamFailures > 0) {
    out.push({
      area: "Upstream (Magento / APIs)",
      title: `${o.upstreamFailures} failed upstream call(s)`,
      fix: "Check upstream availability and timeouts, and make sure failures fall back without caching empty data.",
    });
  }
  return out;
}
