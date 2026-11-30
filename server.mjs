import http from "node:http";
import fs from "node:fs";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { createStore } from "./lib/store.mjs";
import { buildSummary } from "./lib/summary.mjs";
import { DASHBOARD_HTML } from "./lib/dashboard.mjs";
import { scrubText, scrubValue, stripQuery } from "./lib/scrub.mjs";

// Load .env when present (Node 20.12+); real env vars win.
try {
  process.loadEnvFile?.(fileURLToPath(new URL("./.env", import.meta.url)));
} catch {}

const PORT = Number(process.env.PORT) || 4000;
const INGEST_KEY = process.env.INGEST_KEY || "";
const DASHBOARD_USER = process.env.DASHBOARD_USER || "admin";
const DASHBOARD_PASSWORD = process.env.DASHBOARD_PASSWORD || "";
const MONITOR_JS = fileURLToPath(
  new URL("./dist/monitor.global.js", import.meta.url),
);
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_BATCH_EVENTS = 500;
const EVENT_TYPES = new Set([
  "vital",
  "longtask",
  "error",
  "network",
  "pageview",
  "server-error",
  "server-span",
]);

const store = await createStore({
  mongoUri: process.env.MONGODB_URI,
  dbName: process.env.MONGODB_DB,
  retentionDays: Number(process.env.RETENTION_DAYS) || 14,
});

const short = (v, max) => (v ? scrubText(v, max) : undefined);

function sanitizeEvent(e) {
  if (!e || typeof e !== "object" || !EVENT_TYPES.has(e.type)) return null;
  return {
    type: e.type,
    appId: short(e.appId, 100) || "unknown",
    env: short(e.env, 50),
    release: short(e.release, 100),
    host: short(e.host, 200),
    url: scrubText(stripQuery(e.url || "/"), 500),
    ts: Number.isFinite(e.ts) ? e.ts : Date.now(),
    data: e.data && typeof e.data === "object" ? scrubValue(e.data) : {},
  };
}

// Compares secrets in constant time (hashing first equalises lengths).
function safeEqual(a, b) {
  const hash = (s) => crypto.createHash("sha256").update(String(s)).digest();
  return crypto.timingSafeEqual(hash(a), hash(b));
}

function isDashboardAuthorized(req) {
  if (!DASHBOARD_PASSWORD) return true;
  const [scheme, encoded] = (req.headers.authorization || "").split(" ");
  if (scheme !== "Basic" || !encoded) return false;
  const [user, ...rest] = Buffer.from(encoded, "base64").toString().split(":");
  return safeEqual(user, DASHBOARD_USER) && safeEqual(rest.join(":"), DASHBOARD_PASSWORD);
}

// The key comes from a header (server senders) or the batch envelope
// (browsers, since sendBeacon cannot set headers).
function isIngestAuthorized(req, envelopeKey) {
  if (!INGEST_KEY) return true;
  const key = req.headers["x-web-monitor-key"] || envelopeKey || "";
  return safeEqual(key, INGEST_KEY);
}

function handleIngest(req, res) {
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
  req.on("end", async () => {
    if (res.headersSent) return;
    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch {
      return res.writeHead(400).end();
    }
    // Accepts a bare event, an array of events, or { key, events }.
    const isEnvelope = parsed && !Array.isArray(parsed) && Array.isArray(parsed.events);
    if (!isIngestAuthorized(req, isEnvelope ? parsed.key : undefined)) {
      return res.writeHead(401).end();
    }
    const raw = isEnvelope ? parsed.events : Array.isArray(parsed) ? parsed : [parsed];
    const valid = raw.slice(0, MAX_BATCH_EVENTS).map(sanitizeEvent).filter(Boolean);
    try {
      await store.insert(valid);
      res.writeHead(204).end();
    } catch (err) {
      console.error("Failed to store events:", err.message);
      res.writeHead(503).end();
    }
  });
}

async function handleSummary(reqUrl, res) {
  const toMs = Number(reqUrl.searchParams.get("to")) || Date.now();
  const fromMs =
    Number(reqUrl.searchParams.get("from")) || toMs - 30 * 60 * 1000;
  const appId = reqUrl.searchParams.get("appId") || "all";
  const env = reqUrl.searchParams.get("env") || "all";
  try {
    const [events, apps, envs] = await Promise.all([
      store.query({ fromMs, toMs, appId, env }),
      store.listApps(),
      store.listEnvs(),
    ]);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(buildSummary(events, { apps, envs })));
  } catch (err) {
    console.error("Failed to build summary:", err.message);
    res.writeHead(503, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "storage unavailable" }));
  }
}

const server = http.createServer((req, res) => {
  const reqUrl = new URL(req.url, `http://localhost:${PORT}`);

  // Only the collector endpoints are callable from other origins.
  if (reqUrl.pathname === "/ingest" || reqUrl.pathname === "/monitor.js") {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Web-Monitor-Key");
    if (req.method === "OPTIONS") return res.writeHead(204).end();
  }

  if (reqUrl.pathname === "/ingest" && req.method === "POST") {
    return handleIngest(req, res);
  }

  if (reqUrl.pathname === "/monitor.js" && req.method === "GET") {
    if (!fs.existsSync(MONITOR_JS)) {
      res.writeHead(500, { "Content-Type": "text/plain" });
      return res.end('Missing dist/monitor.global.js — run "npm run build" first.');
    }
    res.writeHead(200, {
      "Content-Type": "application/javascript",
      "Cache-Control": "public, max-age=300",
    });
    return fs.createReadStream(MONITOR_JS).pipe(res);
  }

  if (reqUrl.pathname === "/healthz") {
    return res.writeHead(200, { "Content-Type": "text/plain" }).end("ok");
  }

  const isDashboardRoute =
    reqUrl.pathname === "/" ||
    reqUrl.pathname === "/dashboard" ||
    reqUrl.pathname === "/api/summary";
  if (isDashboardRoute && !isDashboardAuthorized(req)) {
    res.writeHead(401, { "WWW-Authenticate": 'Basic realm="web-monitor"' });
    return res.end("Authentication required");
  }

  if ((reqUrl.pathname === "/" || reqUrl.pathname === "/dashboard") && req.method === "GET") {
    res.writeHead(200, { "Content-Type": "text/html" });
    return res.end(DASHBOARD_HTML);
  }

  if (reqUrl.pathname === "/api/summary" && req.method === "GET") {
    return handleSummary(reqUrl, res);
  }

  res.writeHead(404).end("Not found");
});

server.listen(PORT, () => {
  console.log(`SPA Monitor Dashboard running on http://localhost:${PORT}`);
  console.log(
    `Storage: ${store.kind} · ingest key: ${INGEST_KEY ? "required" : "off"} · dashboard login: ${DASHBOARD_PASSWORD ? "on" : "off"}`,
  );
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    server.close();
    store.close().finally(() => process.exit(0));
  });
}
