import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTestDb } from "../helpers/db";

// The other HTTP endpoints: deploy reports, source map uploads, the
// scheduler's alert check and the live count.

const db = useTestDb("api_routes");
const deploys = await import("@/app/api/deploys/route");
const sourcemaps = await import("@/app/api/sourcemaps/route");
const check = await import("@/app/api/alerts/check/route");
const live = await import("@/app/api/live/route");
const liveDevices = await import("@/app/api/live/devices/route");

beforeEach(async () => {
  await db.clear();
  vi.stubEnv("INGEST_KEY", "ingest-key");
  vi.stubEnv("SOURCEMAP_KEY", "map-key");
  vi.stubEnv("CRON_SECRET", "cron-secret");
});
afterEach(() => vi.unstubAllEnvs());

const json = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

describe("POST /api/deploys", () => {
  const report = { app: "shop", env: "production", release: "9f3c2a1b7d4e", commit: "9f3c2a1b7d4e6f80", branch: "main", deployedBy: "dev", url: "https://github.com/acme/shop/commit/9f3c" };

  it("stores a deploy report with the ingest key, in either header", async () => {
    expect((await deploys.POST(json("http://m.test/api/deploys", report, { "X-Web-Monitor-Key": "ingest-key" }))).status).toBe(202);
    expect((await deploys.POST(json("http://m.test/api/deploys", { ...report, notes: "again" }, { Authorization: "Bearer ingest-key" }))).status).toBe(202);
    const docs = await db.store.deploys.find().toArray();
    expect(docs).toHaveLength(1);
    expect(docs[0]).toMatchObject({ release: "9f3c2a1b7d4e", branch: "main", deployedBy: "dev", notes: "again" });
    expect(docs[0].reportedAt).toBeInstanceOf(Date);
  });

  it("refuses a wrong key and invalid bodies", async () => {
    expect((await deploys.POST(json("http://m.test/api/deploys", report, { "X-Web-Monitor-Key": "nope" }))).status).toBe(401);
    expect((await deploys.POST(json("http://m.test/api/deploys", { app: "shop" }, { "X-Web-Monitor-Key": "ingest-key" }))).status).toBe(400);
    expect((await deploys.POST(json("http://m.test/api/deploys", { ...report, url: "http://insecure" }, { "X-Web-Monitor-Key": "ingest-key" }))).status).toBe(400);
  });
});

describe("/api/sourcemaps", () => {
  const map = JSON.stringify({ version: 3, sources: ["a.ts"], names: [], mappings: "AAAA" });
  const req = (method: string, query: string, key = "map-key", body?: string) =>
    new NextRequest(`http://m.test/api/sourcemaps?${query}`, { method, headers: { Authorization: `Bearer ${key}` }, body });

  it("uploads, lists and deletes maps for a release", async () => {
    const put = await sourcemaps.PUT(req("PUT", "app=shop&release=1.0&path=/_next/static/chunks/a.js", "map-key", map));
    expect(put.status).toBe(201);
    const list = await (await sourcemaps.GET(req("GET", "app=shop&release=1.0"))).json();
    expect(list.maps.map((m: { path: string }) => m.path)).toEqual(["/_next/static/chunks/a.js"]);
    const del = await (await sourcemaps.DELETE(req("DELETE", "app=shop&release=1.0"))).json();
    expect(del.deleted).toBe(1);
  });

  it("needs the source map key, not the ingest key", async () => {
    expect((await sourcemaps.PUT(req("PUT", "app=shop&release=1.0&path=/a.js", "ingest-key", map))).status).toBe(401);
    vi.stubEnv("SOURCEMAP_KEY", "");
    expect((await sourcemaps.PUT(req("PUT", "app=shop&release=1.0&path=/a.js", "", map))).status).toBe(503);
  });

  it("only accepts .js paths and real maps", async () => {
    expect((await sourcemaps.PUT(req("PUT", "app=shop&release=1.0&path=/secret.txt", "map-key", map))).status).toBe(400);
    expect((await sourcemaps.PUT(req("PUT", "app=shop&release=1.0&path=/a.js", "map-key", "nope"))).status).toBe(400);
  });
});

describe("/api/alerts/check", () => {
  it("runs the checks only with the scheduler secret", async () => {
    const call = (auth?: string) => check.GET(new Request("http://m.test/api/alerts/check", { headers: auth ? { Authorization: auth } : {} }));
    expect((await call()).status).toBe(401);
    expect((await call("Bearer wrong")).status).toBe(401);
    const ok = await call("Bearer cron-secret");
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ ran: true });
    vi.stubEnv("CRON_SECRET", "");
    expect((await call("Bearer cron-secret")).status).toBe(503);
  });
});

describe("GET /api/live", () => {
  it("returns the live count as JSON without caching", async () => {
    const res = await live.GET(new Request("http://m.test/api/live?env=production"));
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toMatchObject({ total: 0, pages: [], apps: [], devices: { mobile: 0, tablet: 0, desktop: 0, unknown: 0 }, countries: [] });
  });
});

describe("GET /api/live/devices", () => {
  it("returns live figures per device as JSON without caching", async () => {
    const res = await liveDevices.GET(new Request("http://m.test/api/live/devices?env=production"));
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body).toMatchObject({ windowMinutes: 15, browsers: [] });
    expect(body.devices.map((d: { device: string }) => d.device)).toEqual(["mobile", "tablet", "desktop"]);
  });
});
