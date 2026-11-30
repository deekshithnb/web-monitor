export const DASHBOARD_HTML = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>SPA Observability Dashboard</title>
  <style>
    body { margin: 0; font-family: system-ui, sans-serif; background: #111217; color: #d8d9da; padding: 20px; }
    .top { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 16px; }
    .controls { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
    button, input, select { background: #181b1f; color: #d8d9da; border: 1px solid #2c3235; border-radius: 4px; padding: 6px 10px; font-size: 13px; cursor: pointer; }
    button.active { background: #1f60c4; border-color: #5794f2; color: #fff; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin-bottom: 16px; }
    .card { background: #181b1f; border: 1px solid #2c3235; border-radius: 6px; padding: 14px; min-width: 0; }
    .label { font-size: 12px; color: #8e9297; text-transform: uppercase; }
    .section { font-size: 13px; color: #8e9297; text-transform: uppercase; letter-spacing: .04em; margin: 20px 0 10px; }
    .val { font-size: 24px; font-weight: 600; margin-top: 6px; }
    .good { color: #73bf69; } .warn { color: #ff9830; } .poor { color: #f2495c; } .no-data { color: #8e9297; }
    .split { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 12px; margin-bottom: 16px; }
    .item { padding: 8px 0; border-bottom: 1px solid #2c3235; font-size: 13px; display: flex; justify-content: space-between; gap: 8px; overflow-wrap: anywhere; }
    .item:last-child { border-bottom: none; }
    .muted { color: #8e9297; font-size: 12px; }
    code { background: #22252b; padding: 2px 5px; border-radius: 4px; }
    details pre { white-space: pre-wrap; font-size: 11px; color: #9fa3a8; margin: 6px 0 0; }
  </style>
</head>
<body>
  <div class="top">
    <h2 style="margin:0;">SPA Health &amp; Web Vitals</h2>
    <div class="controls">
      <select id="appSelect" onchange="refresh()">
        <option value="all">All Apps</option>
      </select>
      <select id="envSelect" onchange="refresh()">
        <option value="all">All Environments</option>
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
    const tag = (e) => [e.env, e.release].filter(Boolean).map(esc).join(' · ');

    function syncOptions(select, values) {
      const existing = new Set([...select.options].map(o => o.value));
      for (const v of values) {
        if (!existing.has(v.id)) select.add(new Option(v.label, v.id));
      }
    }

    async function refresh() {
      const appSelect = document.getElementById('appSelect');
      const envSelect = document.getElementById('envSelect');
      const to = mode === 'custom' ? customTo : Date.now();
      const from = mode === 'custom' ? customFrom : to - minutes * 60 * 1000;
      const params = new URLSearchParams({ from, to, appId: appSelect.value, env: envSelect.value });
      const res = await fetch('/api/summary?' + params);
      if (!res.ok) return;
      const d = await res.json();

      syncOptions(appSelect, d.apps || []);
      syncOptions(envSelect, (d.envs || []).map(e => ({ id: e, label: e })));

      const s = d.server;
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
          <div class="card"><div class="label">Server Errors</div><div class="val \${s.errorCount > 0 ? 'poor' : 'good'}">\${s.errorCount}</div></div>
          <div class="card"><div class="label">Upstream Failures</div><div class="val \${s.upstreamFailures > 0 ? 'poor' : 'good'}">\${s.upstreamFailures}</div></div>
        </div>
        <div class="card" style="margin-bottom:12px;">
          <div class="label" style="margin-bottom:8px;">Improvement Suggestions</div>
          \${d.suggestions.length ? d.suggestions.map(s => \`
            <div class="item" style="display:block;"><strong>[\${esc(s.area)}] \${esc(s.title)}</strong><br/><span style="color:#9fa3a8;">Fix: \${esc(s.fix)}</span></div>
          \`).join('') : '<div class="item good">All tracked metrics look healthy.</div>'}
        </div>

        <div class="section">Browser</div>
        <div class="split">
          <div class="card">
            <div class="label" style="margin-bottom:8px;">Top Visited URLs</div>
            \${d.topUrls.map(u => \`<div class="item"><code>\${esc(u.url)}</code><span><strong>\${u.hits}</strong> hits · \${u.errors} err</span></div>\`).join('') || '<div class="item">No page hits yet</div>'}
          </div>
          <div class="card">
            <div class="label" style="margin-bottom:8px;">Recent Errors</div>
            \${d.recentErrors.map(e => \`<div class="item"><span><code>\${esc(e.data.kind || 'error')}</code> \${esc(e.data.message)} <span class="muted">\${tag(e)}</span></span><span>\${esc(e.url)}</span></div>\`).join('') || '<div class="item">None</div>'}
          </div>
          <div class="card">
            <div class="label" style="margin-bottom:8px;">Recent Network Calls</div>
            \${d.recentNetwork.map(n => \`<div class="item"><span><code>\${esc(n.data.status || 'ERR')}</code> \${esc(n.data.target)}</span><span>\${esc(n.data.duration)}ms</span></div>\`).join('') || '<div class="item">None</div>'}
          </div>
        </div>

        <div class="section">Server</div>
        <div class="split">
          <div class="card">
            <div class="label" style="margin-bottom:8px;">Recent Server Errors</div>
            \${s.recentErrors.map(e => \`<div class="item" style="display:block;">
              <div><code>\${esc(e.data.kind || 'request')}</code> \${esc(e.data.message)}</div>
              <div class="muted">\${esc(e.data.method || '')} \${esc(e.data.routePath || e.url)} · \${esc(e.data.routeType || '')} · \${tag(e)}</div>
              \${e.data.stack ? \`<details><summary class="muted">stack</summary><pre>\${esc(e.data.stack)}</pre></details>\` : ''}
            </div>\`).join('') || '<div class="item">None</div>'}
          </div>
          <div class="card">
            <div class="label" style="margin-bottom:8px;">Slowest Upstream Calls (p75)</div>
            \${s.upstream.map(u => \`<div class="item"><span><code>\${esc(u.name)}</code> <span class="muted">\${u.calls} calls\${u.failures ? ' · <span class="poor">' + u.failures + ' failed</span>' : ''}</span></span><span class="\${u.p75 > 1000 ? 'warn' : ''}">\${u.p75}ms</span></div>\`).join('') || '<div class="item">No upstream calls yet</div>'}
          </div>
          <div class="card">
            <div class="label" style="margin-bottom:8px;">Recent Upstream Failures</div>
            \${s.recentFailures.map(f => \`<div class="item"><span><code>\${esc(f.data.reason || f.data.status || 'failed')}</code> \${esc(f.data.name)} <span class="muted">\${esc(f.data.message || '')}</span></span><span>\${esc(f.data.durationMs)}ms</span></div>\`).join('') || '<div class="item">None</div>'}
          </div>
        </div>
      \`;
    }
    refresh();
    setInterval(refresh, 2500);
  </script>
</body>
</html>`;
