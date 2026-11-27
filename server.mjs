import http from "node:http";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const PORT = Number(process.env.PORT) || 4000;
const MONITOR_JS = fileURLToPath(
  new URL("./dist/monitor.global.js", import.meta.url),
);
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_EVENTS = 10000;
const EVENT_TYPES = new Set(["vital", "longtask", "error", "network", "pageview"]);

const events = [];

function sanitizeEvent(e) {
  if (!e || typeof e !== "object" || !EVENT_TYPES.has(e.type)) return null;
  return {
    type: e.type,
    appId: String(e.appId || "unknown").slice(0, 100),
    host: e.host ? String(e.host).slice(0, 200) : undefined,
    url: String(e.url || "/").slice(0, 500),
    ts: Number.isFinite(e.ts) ? e.ts : Date.now(),
    data: e.data && typeof e.data === "object" ? e.data : {},
  };
}

const THRESHOLDS = {
  LCP: [2500, 4000],
  CLS: [0.1, 0.25],
  INP: [200, 500],
  FCP: [1800, 3000],
  TTFB: [800, 1800],
};

function p75(nums) {
  if (!nums.length) return null;
  const sorted = [...nums].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.75))];
}

function buildSummary(fromMs, toMs, appId) {
  const appsMap = new Map();
  for (const e of events) {
    if (e.appId && !appsMap.has(e.appId)) {
      appsMap.set(e.appId, e.host ? `${e.appId} (${e.host})` : e.appId);
    }
  }

  const filtered = events.filter(
    (e) =>
      e.ts >= fromMs &&
      e.ts <= toMs &&
      (!appId || appId === "all" || e.appId === appId),
  );

  const vitals = {};
  for (const name of Object.keys(THRESHOLDS)) {
    const vals = filtered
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

  const longTasks = filtered.filter((e) => e.type === "longtask");
  const blockingMs = Math.round(
    longTasks.reduce(
      (sum, e) => sum + Math.max(0, (e.data?.duration || 0) - 50),
      0,
    ),
  );
  const errors = filtered.filter((e) => e.type === "error");
  const failedNet = filtered.filter(
    (e) => e.type === "network" && (e.data?.status >= 400 || e.data?.error),
  );

  const urlStats = new Map();
  for (const e of filtered) {
    const url = e.url || "/";
    if (!urlStats.has(url)) urlStats.set(url, { url, hits: 0, errors: 0 });
    if (e.type === "pageview") urlStats.get(url).hits += 1;
    if (e.type === "error") urlStats.get(url).errors += 1;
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
  score = Math.max(0, score);

  const suggestions = [];
  if (vitals.CLS.p75 > 0.1) {
    const clsEvent = [...filtered]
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
    const lcpEvent = [...filtered]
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

  return {
    apps: [...appsMap.entries()].map(([id, label]) => ({ id, label })),
    score,
    vitals,
    blockingMs,
    errorCount: errors.length,
    totalHits: topUrls.reduce((s, u) => s + u.hits, 0),
    topUrls,
    recentErrors: errors.slice(-10).reverse(),
    recentNetwork: filtered
      .filter((e) => e.type === "network")
      .slice(-10)
      .reverse(),
    suggestions,
  };
}

const DASHBOARD_HTML = `<!doctype html>
<html>
<head>
  <title>SPA Observability Dashboard</title>
  <style>
    body { margin: 0; font-family: system-ui, sans-serif; background: #111217; color: #d8d9da; padding: 20px; }
    .top { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 16px; }
    .controls { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
    button, input, select { background: #181b1f; color: #d8d9da; border: 1px solid #2c3235; border-radius: 4px; padding: 6px 10px; font-size: 13px; cursor: pointer; }
    button.active { background: #1f60c4; border-color: #5794f2; color: #fff; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin-bottom: 16px; }
    .card { background: #181b1f; border: 1px solid #2c3235; border-radius: 6px; padding: 14px; }
    .label { font-size: 12px; color: #8e9297; text-transform: uppercase; }
    .val { font-size: 24px; font-weight: 600; margin-top: 6px; }
    .good { color: #73bf69; } .warn { color: #ff9830; } .poor { color: #f2495c; } .no-data { color: #8e9297; }
    .split { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 12px; margin-bottom: 16px; }
    .item { padding: 8px 0; border-bottom: 1px solid #2c3235; font-size: 13px; display: flex; justify-content: space-between; gap: 8px; }
    .item:last-child { border-bottom: none; }
    code { background: #22252b; padding: 2px 5px; border-radius: 4px; }
  </style>
</head>
<body>
  <div class="top">
    <h2 style="margin:0;">SPA Health &amp; Web Vitals</h2>
    <div class="controls">
      <select id="appSelect" onchange="refresh()">
        <option value="all">All Apps</option>
      </select>
      <button onclick="setRange(30, this)" class="active">Last 30m</button>
      <button onclick="setRange(60, this)">Last 1h</button>
      <button onclick="setRange(360, this)">Last 6h</button>
      <button onclick="setRange(1440, this)">Last 24h</button>
      <input type="datetime-local" id="fromInput" />
      <input type="datetime-local" id="toInput" />
      <button onclick="applyCustom()">Custom</button>
    </div>
  </div>
  <div id="app">Waiting for telemetry from your React/Next.js app...</div>
  <script>
    let mode = 'preset', minutes = 30, customFrom = null, customTo = null;

    function setRange(mins, btn) {
      mode = 'preset'; minutes = mins;
      document.querySelectorAll('.controls button').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      refresh();
    }

    function applyCustom() {
      const f = document.getElementById('fromInput').value;
      const t = document.getElementById('toInput').value;
      if (!f || !t) return alert('Select both From and To dates.');
      mode = 'custom'; customFrom = new Date(f).getTime(); customTo = new Date(t).getTime();
      document.querySelectorAll('.controls button').forEach(b => b.classList.remove('active'));
      refresh();
    }

    const fmt = (k, v) => v === null ? '—' : k === 'CLS' ? v.toFixed(3) : Math.round(v) + ' ms';
    // Telemetry comes from untrusted browsers: escape everything rendered via innerHTML.
    const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

    async function refresh() {
      const appSelect = document.getElementById('appSelect');
      const to = mode === 'custom' ? customTo : Date.now();
      const from = mode === 'custom' ? customFrom : to - minutes * 60 * 1000;
      const d = await (await fetch(\`/api/summary?from=\${from}&to=\${to}&appId=\${encodeURIComponent(appSelect.value)}\`)).json();

      const existing = new Set([...appSelect.options].map(o => o.value));
      for (const a of d.apps || []) {
        if (!existing.has(a.id)) appSelect.add(new Option(a.label, a.id));
      }

      const scoreCls = d.score >= 85 ? 'good' : d.score >= 60 ? 'warn' : 'poor';
      document.getElementById('app').innerHTML = \`
        <div class="grid">
          <div class="card"><div class="label">Health Score</div><div class="val \${scoreCls}">\${d.score} / 100</div></div>
          <div class="card"><div class="label">Total Page Hits</div><div class="val">\${d.totalHits}</div></div>
          \${Object.entries(d.vitals).map(([k, v]) => \`
            <div class="card"><div class="label">\${k} (p75)</div><div class="val \${v.status}">\${fmt(k, v.p75)}</div></div>
          \`).join('')}
          <div class="card"><div class="label">Blocking</div><div class="val \${d.blockingMs > 200 ? 'warn' : 'good'}">\${d.blockingMs} ms</div></div>
          <div class="card"><div class="label">Client Errors</div><div class="val \${d.errorCount > 0 ? 'poor' : 'good'}">\${d.errorCount}</div></div>
        </div>
        <div class="card" style="margin-bottom:12px;">
          <div class="label" style="margin-bottom:8px;">Improvement Suggestions</div>
          \${d.suggestions.length ? d.suggestions.map(s => \`
            <div class="item" style="display:block;"><strong>[\${esc(s.area)}] \${esc(s.title)}</strong><br/><span style="color:#9fa3a8;">Fix: \${esc(s.fix)}</span></div>
          \`).join('') : '<div class="item good">All tracked metrics look healthy.</div>'}
        </div>
        <div class="split">
          <div class="card">
            <div class="label" style="margin-bottom:8px;">Top Visited URLs</div>
            \${d.topUrls.map(u => \`<div class="item"><code>\${esc(u.url)}</code><span><strong>\${u.hits}</strong> hits · \${u.errors} err</span></div>\`).join('') || '<div class="item">No page hits yet</div>'}
          </div>
          <div class="card">
            <div class="label" style="margin-bottom:8px;">Recent Errors</div>
            \${d.recentErrors.map(e => \`<div class="item"><span><code>\${esc(e.data.kind || 'error')}</code> \${esc(e.data.message)}</span><span>\${esc(e.url)}</span></div>\`).join('') || '<div class="item">None</div>'}
          </div>
          <div class="card">
            <div class="label" style="margin-bottom:8px;">Recent Network Calls</div>
            \${d.recentNetwork.map(n => \`<div class="item"><span><code>\${esc(n.data.status || 'ERR')}</code> \${esc(n.data.target)}</span><span>\${esc(n.data.duration)}ms</span></div>\`).join('') || '<div class="item">None</div>'}
          </div>
        </div>
      \`;
    }
    refresh();
    setInterval(refresh, 2500);
  </script>
</body>
</html>`;

http
  .createServer((req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    if (req.method === "OPTIONS") return res.writeHead(204).end();

    const reqUrl = new URL(req.url, `http://localhost:${PORT}`);

    if (
      (reqUrl.pathname === "/" || reqUrl.pathname === "/dashboard") &&
      req.method === "GET"
    ) {
      res.writeHead(200, { "Content-Type": "text/html" });
      return res.end(DASHBOARD_HTML);
    }

    if (reqUrl.pathname === "/api/summary" && req.method === "GET") {
      const toMs = Number(reqUrl.searchParams.get("to")) || Date.now();
      const fromMs =
        Number(reqUrl.searchParams.get("from")) || toMs - 30 * 60 * 1000;
      const appId = reqUrl.searchParams.get("appId") || "all";
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify(buildSummary(fromMs, toMs, appId)));
    }

    if (reqUrl.pathname === "/monitor.js" && req.method === "GET") {
      if (!fs.existsSync(MONITOR_JS)) {
        res.writeHead(500, { "Content-Type": "text/plain" });
        return res.end(
          'Missing dist/monitor.global.js — run "npm run build" first.',
        );
      }
      res.writeHead(200, { "Content-Type": "application/javascript" });
      return fs.createReadStream(MONITOR_JS).pipe(res);
    }

    if (reqUrl.pathname === "/ingest" && req.method === "POST") {
      let body = "";
      let size = 0;
      req.on("data", (chunk) => {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) {
          res.writeHead(413).end();
          req.destroy();
          return;
        }
        body += chunk;
      });
      req.on("end", () => {
        if (res.headersSent) return;
        try {
          const batch = JSON.parse(body);
          const valid = (Array.isArray(batch) ? batch : [batch])
            .map(sanitizeEvent)
            .filter(Boolean);
          events.push(...valid);
          if (events.length > MAX_EVENTS) {
            events.splice(0, events.length - MAX_EVENTS);
          }
        } catch {}
        res.writeHead(204).end();
      });
      return;
    }

    res.writeHead(404).end("Not found");
  })
  .listen(PORT, () =>
    console.log(`SPA Monitor Dashboard running on http://localhost:${PORT}`),
  );
