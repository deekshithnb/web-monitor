export const THRESHOLDS = {
  LCP: [2500, 4000],
  CLS: [0.1, 0.25],
  INP: [200, 500],
  FCP: [1800, 3000],
  TTFB: [800, 1800],
};

// An upstream call slower than this (p75) gets a suggestion.
const SLOW_UPSTREAM_MS = 1000;

function p75(nums) {
  if (!nums.length) return null;
  const sorted = [...nums].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.75))];
}

function buildServerSummary(events) {
  const errors = events.filter((e) => e.type === "server-error");
  const spans = events.filter((e) => e.type === "server-span");

  const byName = new Map();
  for (const s of spans) {
    const name = s.data?.name || "unknown";
    if (!byName.has(name)) byName.set(name, { durations: [], failures: 0 });
    const entry = byName.get(name);
    entry.durations.push(Number(s.data?.durationMs) || 0);
    if (s.data?.ok === false) entry.failures += 1;
  }
  const upstream = [...byName]
    .map(([name, { durations, failures }]) => ({
      name,
      calls: durations.length,
      p75: Math.round(p75(durations)),
      failures,
    }))
    .sort((a, b) => b.p75 - a.p75)
    .slice(0, 10);

  return {
    errorCount: errors.length,
    recentErrors: errors.slice(-10).reverse(),
    upstream,
    upstreamFailures: upstream.reduce((sum, u) => sum + u.failures, 0),
    recentFailures: spans
      .filter((s) => s.data?.ok === false)
      .slice(-10)
      .reverse(),
  };
}

export function buildSummary(events, { apps = [], envs = [] } = {}) {
  const vitals = {};
  for (const name of Object.keys(THRESHOLDS)) {
    const vals = events
      .filter((e) => e.type === "vital" && e.data?.name === name)
      .map((e) => e.data.value);
    const val = p75(vals);
    const [good, poor] = THRESHOLDS[name];
    vitals[name] = {
      p75: val,
      status:
        val === null
          ? "no-data"
          : val <= good
            ? "good"
            : val <= poor
              ? "warn"
              : "poor",
      samples: vals.length,
    };
  }

  const longTasks = events.filter((e) => e.type === "longtask");
  const blockingMs = Math.round(
    longTasks.reduce(
      (sum, e) => sum + Math.max(0, (e.data?.duration || 0) - 50),
      0,
    ),
  );
  const errors = events.filter((e) => e.type === "error");
  const failedNet = events.filter(
    (e) => e.type === "network" && (e.data?.status >= 400 || e.data?.error),
  );
  const server = buildServerSummary(events);

  const urlStats = new Map();
  for (const e of events) {
    const url = e.url || "/";
    if (!urlStats.has(url)) urlStats.set(url, { url, hits: 0, errors: 0 });
    if (e.type === "pageview") urlStats.get(url).hits += 1;
    if (e.type === "error" || e.type === "server-error") {
      urlStats.get(url).errors += 1;
    }
  }
  const topUrls = [...urlStats.values()]
    .filter((u) => u.hits > 0 || u.errors > 0)
    .sort((a, b) => b.hits - a.hits)
    .slice(0, 10);

  let score = 100;
  if (vitals.LCP.status === "warn") score -= 12;
  if (vitals.LCP.status === "poor") score -= 25;
  if (vitals.CLS.status === "warn") score -= 10;
  if (vitals.CLS.status === "poor") score -= 20;
  if (vitals.INP.status === "warn") score -= 12;
  if (vitals.INP.status === "poor") score -= 25;
  if (blockingMs > 200) score -= Math.min(15, Math.floor(blockingMs / 100) * 3);
  score -= Math.min(20, errors.length * 4);
  score -= Math.min(10, failedNet.length * 2);
  score -= Math.min(15, server.errorCount * 3);
  score -= Math.min(10, server.upstreamFailures * 2);
  score = Math.max(0, score);

  const suggestions = [];
  if (vitals.CLS.p75 > 0.1) {
    const clsEvent = [...events]
      .reverse()
      .find((e) => e.type === "vital" && e.data?.name === "CLS");
    const target =
      clsEvent?.data?.attribution?.largestShiftTarget || "dynamic element";
    suggestions.push({
      area: "CLS",
      title: `Layout shift (${vitals.CLS.p75.toFixed(3)}) on ${target}`,
      fix: "Set explicit width/height or CSS aspect-ratio on images/containers, and use Next.js next/font.",
    });
  }
  if (vitals.LCP.p75 > 2500) {
    const lcpEvent = [...events]
      .reverse()
      .find((e) => e.type === "vital" && e.data?.name === "LCP");
    const el = lcpEvent?.data?.attribution?.element || "hero element";
    suggestions.push({
      area: "LCP",
      title: `Slow LCP (${Math.round(vitals.LCP.p75)}ms) on ${el}`,
      fix: "Add priority={true} to above-the-fold Next.js <Image> and defer non-critical scripts.",
    });
  }
  if (vitals.INP.p75 > 200 || blockingMs > 200) {
    suggestions.push({
      area: "Responsiveness (INP / Long Tasks)",
      title: `Main thread blocked for ${blockingMs}ms across ${longTasks.length} long tasks`,
      fix: "Code-split heavy React/Next.js components with React.lazy() or next/dynamic.",
    });
  }
  if (errors.length > 0) {
    suggestions.push({
      area: "JS Errors",
      title: `${errors.length} client error(s) captured`,
      fix: `Wrap unstable subtrees in a React ErrorBoundary. Latest: "${errors[errors.length - 1]?.data?.message}".`,
    });
  }
  if (failedNet.length > 0) {
    suggestions.push({
      area: "Network",
      title: `${failedNet.length} failed API/fetch request(s)`,
      fix: `Inspect ${failedNet[failedNet.length - 1]?.data?.target} and add retry/fallback UI.`,
    });
  }
  if (server.errorCount > 0) {
    const latest = server.recentErrors[0];
    suggestions.push({
      area: "Server Errors",
      title: `${server.errorCount} server error(s) while rendering or handling requests`,
      fix: `Latest on ${latest?.data?.routePath || latest?.url}: "${latest?.data?.message}". Check the stack in Recent Server Errors.`,
    });
  }
  const slowest = server.upstream.find((u) => u.p75 > SLOW_UPSTREAM_MS);
  if (slowest) {
    suggestions.push({
      area: "Upstream (Magento / APIs)",
      title: `Slow upstream call "${slowest.name}" (p75 ${slowest.p75}ms over ${slowest.calls} calls)`,
      fix: "Cache the result with 'use cache' / cacheLife, request fewer fields, or move it out of the critical render path.",
    });
  }
  if (server.upstreamFailures > 0) {
    suggestions.push({
      area: "Upstream (Magento / APIs)",
      title: `${server.upstreamFailures} failed upstream call(s)`,
      fix: "Check Magento/API availability and timeouts, and make sure failures fall back without caching empty data.",
    });
  }

  return {
    apps,
    envs,
    score,
    vitals,
    blockingMs,
    errorCount: errors.length,
    totalHits: topUrls.reduce((s, u) => s + u.hits, 0),
    topUrls,
    recentErrors: errors.slice(-10).reverse(),
    recentNetwork: events
      .filter((e) => e.type === "network")
      .slice(-10)
      .reverse(),
    server,
    suggestions,
  };
}
