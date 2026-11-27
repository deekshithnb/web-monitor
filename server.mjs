import http from "node:http";
import fs from "node:fs";

const events = [];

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

function buildSummary(fromMs, toMs) {
  const filtered = events.filter((e) => e.ts >= fromMs && e.ts <= toMs);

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

  // Top Visited URLs (pageview hits + errors per URL)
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
      title: `Layout shift detected (${vitals.CLS.p75.toFixed(3)}) on ${target}`,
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
      title: `Slow Largest Contentful Paint (${Math.round(vitals.LCP.p75)}ms) on ${el}`,
      fix: "Add priority={true} to above-the-fold Next.js <Image> and defer non-critical scripts.",
    });
  }
  if (vitals.INP.p75 > 200 || blockingMs > 200) {
    suggestions.push({
      area: "Responsiveness (INP / Long Tasks)",
      title: `Main thread blocked for ${blockingMs}ms across ${longTasks.length} long tasks`,
      fix: "Code-split heavy components with React.lazy() or next/dynamic.",
    });
  }
  if (errors.length > 0) {
    suggestions.push({
      area: "JS Errors",
      title: `${errors.length} client error(s) in selected timeframe`,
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
    score,
    vitals,
    blockingMs,
    errorCount: errors.length,
    totalHits: topUrls.reduce((s, u) => s + u.hits, 0),
    topUrls,
    recentErrors: errors.slice(-8).reverse(),
    recentNetwork: filtered
      .filter((e) => e.type === "network")
      .slice(-8)
      .reverse(),
    suggestions,
  };
}

http
  .createServer((req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    if (req.method === "OPTIONS") return res.writeHead(204).end();

    const reqUrl = new URL(req.url, "http://localhost:4000");

    if (reqUrl.pathname === "/" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "text/html" });
      return res.end(`<!doctype html>
<html>
<body style="font-family: sans-serif; padding: 24px;">
  <h2>Local Monitor Test Page</h2>
  <p><a href="/dashboard">Open Grafana-like Dashboard &rarr;</a></p>
  <div id="shift-box" style="height: 0;"></div>
  <button onclick="history.pushState({}, '', '/checkout')">Visit /checkout</button>
  <button onclick="history.pushState({}, '', '/pricing')">Visit /pricing</button>
  <button onclick="history.pushState({}, '', '/')">Visit /</button>
  <button onclick="console.error('Test console error')">Trigger console.error</button>
  <button onclick="setTimeout(() => { throw new Error('Test uncaught error'); }, 0)">Trigger Uncaught Error</button>
  <button onclick="fetch('/api-test').catch(() => {})">Trigger 404 Fetch</button>
  <button onclick="document.getElementById('shift-box').style.height='120px'">Trigger Layout Shift (CLS)</button>
  <script src="/monitor.js" data-endpoint="http://localhost:4000/ingest" data-app-id="local-test" defer></script>
</body>
</html>`);
    }

    if (reqUrl.pathname === "/dashboard" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "text/html" });
      return res.end(`<!doctype html>
<html>
<head>
  <title>Local Observability Dashboard</title>
  <style>
    body { margin: 0; font-family: system-ui, sans-serif; background: #111217; color: #d8d9da; padding: 20px; }
    .top { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 16px; }
    .controls { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
    button, input { background: #181b1f; color: #d8d9da; border: 1px solid #2c3235; border-radius: 4px; padding: 6px 10px; font-size: 13px; cursor: pointer; }
    button.active { background: #1f60c4; border-color: #5794f2; color: #fff; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(155px, 1fr)); gap: 12px; margin-bottom: 16px; }
    .card { background: #181b1f; border: 1px solid #2c3235; border-radius: 6px; padding: 14px; }
    .label { font-size: 12px; color: #8e9297; text-transform: uppercase; }
    .val { font-size: 24px; font-weight: 600; margin-top: 6px; }
    .good { color: #73bf69; } .warn { color: #ff9830; } .poor { color: #f2495c; } .no-data { color: #8e9297; }
    .split { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 12px; margin-bottom: 16px; }
    .item { padding: 8px 0; border-bottom: 1px solid #2c3235; font-size: 13px; display: flex; justify-content: space-between; gap: 8px; }
    .item:last-child { border-bottom: none; }
    code { background: #22252b; padding: 2px 5px; border-radius: 4px; }
    a { color: #5794f2; text-decoration: none; font-size: 13px; }
  </style>
</head>
<body>
  <div class="top">
    <div>
      <h2 style="margin:0;">Frontend Health &amp; Telemetry</h2>
      <a href="/">&larr; Back to Test Generator</a>
    </div>
    <div class="controls">
      <button onclick="setRange(30, this)" class="active">Last 30m</button>
      <button onclick="setRange(60, this)">Last 1h</button>
      <button onclick="setRange(360, this)">Last 6h</button>
      <button onclick="setRange(1440, this)">Last 24h</button>
      <input type="datetime-local" id="fromInput" />
      <input type="datetime-local" id="toInput" />
      <button onclick="applyCustom()">Custom</button>
    </div>
  </div>
  <div id="app">Loading...</div>
  <script>
    let mode = 'preset';
    let minutes = 30;
    let customFrom = null;
    let customTo = null;

    function setRange(mins, btn) {
      mode = 'preset';
      minutes = mins;
      document.querySelectorAll('.controls button').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      refresh();
    }

    function applyCustom() {
      const f = document.getElementById('fromInput').value;
      const t = document.getElementById('toInput').value;
      if (!f || !t) return alert('Select both From and To dates.');
      mode = 'custom';
      customFrom = new Date(f).getTime();
      customTo = new Date(t).getTime();
      document.querySelectorAll('.controls button').forEach(b => b.classList.remove('active'));
      refresh();
    }

    const fmt = (k, v) => v === null ? '—' : k === 'CLS' ? v.toFixed(3) : Math.round(v) + ' ms';

    async function refresh() {
      const to = mode === 'custom' ? customTo : Date.now();
      const from = mode === 'custom' ? customFrom : to - minutes * 60 * 1000;
      const d = await (await fetch(\`/api/summary?from=\${from}&to=\${to}\`)).json();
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
            <div class="item" style="display:block;"><strong>[\${s.area}] \${s.title}</strong><br/><span style="color:#9fa3a8;">Fix: \${s.fix}</span></div>
          \`).join('') : '<div class="item good">All tracked metrics look healthy.</div>'}
        </div>
        <div class="split">
          <div class="card">
            <div class="label" style="margin-bottom:8px;">Top Visited URLs</div>
            \${d.topUrls.map(u => \`<div class="item"><code>\${u.url}</code><span><strong>\${u.hits}</strong> hits · \${u.errors} err</span></div>\`).join('') || '<div class="item">No page hits yet</div>'}
          </div>
          <div class="card">
            <div class="label" style="margin-bottom:8px;">Recent Errors</div>
            \${d.recentErrors.map(e => \`<div class="item"><span><code>\${e.data.kind || 'error'}</code> \${e.data.message}</span><span>\${e.url}</span></div>\`).join('') || '<div class="item">None</div>'}
          </div>
          <div class="card">
            <div class="label" style="margin-bottom:8px;">Recent Network Calls</div>
            \${d.recentNetwork.map(n => \`<div class="item"><span><code>\${n.data.status || 'ERR'}</code> \${n.data.target}</span><span>\${n.data.duration}ms</span></div>\`).join('') || '<div class="item">None</div>'}
          </div>
        </div>
      \`;
    }
    refresh();
    setInterval(refresh, 2500);
  </script>
</body>
</html>`);
    }

    if (reqUrl.pathname === "/api/summary" && req.method === "GET") {
      const toMs = Number(reqUrl.searchParams.get("to")) || Date.now();
      const fromMs =
        Number(reqUrl.searchParams.get("from")) || toMs - 30 * 60 * 1000;
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify(buildSummary(fromMs, toMs)));
    }

    if (reqUrl.pathname === "/monitor.js") {
      if (!fs.existsSync("./dist/monitor.global.js")) {
        res.writeHead(500, { "Content-Type": "text/plain" });
        return res.end(
          'Missing dist/monitor.global.js — run "npx tsup" first.',
        );
      }
      res.writeHead(200, { "Content-Type": "application/javascript" });
      return fs.createReadStream("./dist/monitor.global.js").pipe(res);
    }

    if (reqUrl.pathname === "/ingest" && req.method === "POST") {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        try {
          const batch = JSON.parse(body);
          events.push(...(Array.isArray(batch) ? batch : [batch]));
        } catch {}
        res.writeHead(204).end();
      });
      return;
    }

    res.writeHead(404).end("Not found");
  })
  .listen(4000, () =>
    console.log(
      "Test page: http://localhost:4000 | Dashboard: http://localhost:4000/dashboard",
    ),
  );
