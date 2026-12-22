import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ago, MIN, useTestDb } from "../helpers/db";
import { browserError, ingest, pageview, sid } from "../helpers/seed";

// The /ingest endpoint end to end: authentication, limits, and what is stored.

const after = vi.hoisted(() => vi.fn());
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), after }));

const db = useTestDb("ingest_api");
const { POST } = await import("@/app/api/ingest/route");

const KEY = "test-ingest-key";
const send = (body: unknown, headers: Record<string, string> = { "X-Web-Monitor-Key": KEY }) =>
  POST(new Request("http://monitor.test/api/ingest", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }));

beforeEach(async () => {
  vi.stubEnv("INGEST_KEY", KEY);
  after.mockClear();
  await db.clear();
});
afterEach(() => vi.unstubAllEnvs());

describe("POST /ingest", () => {
  it("stores a valid batch and answers 202", async () => {
    const res = await send([pageview(), browserError("boom")]);
    expect(res.status).toBe(202);
    expect(await db.store.events.countDocuments()).toBe(1);
    expect(await db.store.errors.countDocuments()).toBe(1);
    expect(await db.store.issues.countDocuments()).toBe(1);
  });

  it("accepts the key inside the body, as browsers send it with sendBeacon", async () => {
    const res = await send({ key: KEY, events: [pageview()] }, {});
    expect(res.status).toBe(202);
  });

  it("refuses a missing or wrong key", async () => {
    expect((await send([pageview()], {})).status).toBe(401);
    expect((await send([pageview()], { "X-Web-Monitor-Key": "nope" })).status).toBe(401);
    expect(await db.store.events.countDocuments()).toBe(0);
  });

  it("refuses to run open in production without INGEST_KEY", async () => {
    vi.stubEnv("INGEST_KEY", "");
    vi.stubEnv("NODE_ENV", "production");
    expect((await send([pageview()])).status).toBe(503);
  });

  it("rejects bodies that are not JSON or are too large", async () => {
    expect((await send("{not json")).status).toBe(400);
    expect((await send("x".repeat(1024 * 1024 + 10))).status).toBe(413);
  });

  it("checks alerts after the response only when errors arrived", async () => {
    await send([pageview()]);
    expect(after).not.toHaveBeenCalled();
    await send([browserError("boom")]);
    expect(after).toHaveBeenCalledTimes(1);
  });

  it("never stores query strings", async () => {
    await send([pageview({ url: "/checkout?email=jane@x.com&token=abc" })]);
    const doc = await db.store.events.findOne();
    expect(doc?.route).toBe("/checkout");
    expect(JSON.stringify(doc)).not.toContain("token=abc");
  });
});

describe("issues", () => {
  it("groups repeats into one issue with a count", async () => {
    await ingest([browserError("Loading chunk 812 failed", { name: "ChunkLoadError" }), browserError("Loading chunk 9635 failed", { name: "ChunkLoadError" })]);
    const issues = await db.store.issues.find().toArray();
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ count: 2, status: "open", source: "browser" });
  });

  it("remembers the release that created the issue and the latest one", async () => {
    await ingest([browserError("boom", { release: "1.0.0", ts: Date.now() - 2 * MIN })]);
    await ingest([browserError("boom", { release: "1.1.0" })]);
    const issue = await db.store.issues.findOne();
    expect(issue).toMatchObject({ firstRelease: "1.0.0", lastRelease: "1.1.0", count: 2 });
  });

  it("reopens a resolved issue on a newer occurrence only", async () => {
    await ingest([browserError("boom", { ts: Date.now() - 30 * MIN })]);
    await db.store.issues.updateOne({}, { $set: { status: "resolved", resolvedAt: ago(10 * MIN) } });

    // An old occurrence that arrives late does not reopen it.
    await ingest([browserError("boom", { ts: Date.now() - 20 * MIN })]);
    expect((await db.store.issues.findOne())?.status).toBe("resolved");

    await ingest([browserError("boom")]);
    const issue = await db.store.issues.findOne();
    expect(issue?.status).toBe("open");
    expect(issue?.reopenedAt).toBeInstanceOf(Date);
  });

  it("keeps ignored issues ignored but counting", async () => {
    await ingest([browserError("noise")]);
    await db.store.issues.updateOne({}, { $set: { status: "ignored" } });
    await ingest([browserError("noise")]);
    expect(await db.store.issues.findOne()).toMatchObject({ status: "ignored", count: 2 });
  });
});

describe("releases and live visitors", () => {
  it("records when each release is first seen, once", async () => {
    await ingest([pageview({ release: "2.0.0" })]);
    const first = await db.store.deploys.findOne({ release: "2.0.0" });
    expect(first?.firstSeenAt).toBeInstanceOf(Date);
    await ingest([pageview({ release: "2.0.0" })]);
    expect(await db.store.deploys.countDocuments({ release: "2.0.0" })).toBe(1);
    expect((await db.store.deploys.findOne({ release: "2.0.0" }))?.firstSeenAt).toEqual(first?.firstSeenAt);
  });

  it("counts live visitors from their pings only", async () => {
    await ingest([pageview({ url: "/cart" }), { ...pageview({ url: "/" }), type: "presence", data: { id: sid(2) } }]);
    const presence = await db.store.presence.find().toArray();
    expect(presence.map((p) => p.route)).toEqual(["/"]);
  });

  it("drops session ids and clicks sent by older script versions", async () => {
    await ingest([
      { ...pageview(), sessionId: sid(9) },
      { ...pageview(), type: "click", sessionId: sid(9), data: { selector: "button#buy", text: "Buy" } },
    ]);
    const events = await db.store.events.find().toArray();
    expect(events.map((e) => e.type)).toEqual(["pageview"]);
    expect(JSON.stringify(events)).not.toContain(sid(9));
  });
});
