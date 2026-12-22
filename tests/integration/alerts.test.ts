import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { newRule } from "@/lib/alerts/rules";
import { runAlertChecks } from "@/lib/alerts/run";
import type { AlertKind, AlertRuleDoc } from "@/lib/types";
import { ago, HOUR, MIN, useTestDb } from "../helpers/db";
import { browserError, ingest, sid, upstreamCall, vital } from "../helpers/seed";

// Every alert rule, end to end: data in, rule evaluated, webhook delivered
// (signed), history written, cooldown respected.

const db = useTestDb("alerts");
const SECRET = "hook-secret";
type Hook = { body: { kind: string; title: string; key: string; event: string }; signature: string | undefined; raw: string };
let received: Hook[] = [];
let server: Server;
let hookUrl = "";
let channelId: ObjectId;

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      received.push({ body: JSON.parse(raw), signature: req.headers["x-web-monitor-signature"] as string | undefined, raw });
      res.end("ok");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  hookUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

beforeEach(async () => {
  await db.clear();
  received = [];
  const now = new Date();
  ({ insertedId: channelId } = await db.store.alertChannels.insertOne({ name: "Hook", type: "webhook", url: hookUrl, secret: SECRET, createdAt: now, updatedAt: now }));
});

async function addRule(kind: AlertKind, over: Partial<AlertRuleDoc> = {}) {
  await db.store.alertRules.insertOne(newRule(kind, { channelIds: [channelId], ...over }));
}

const run = () => runAlertChecks({ origin: "http://monitor.test", force: true });

describe("alert rules", () => {
  it("new issue: alerts once per new issue, signed, with a link", async () => {
    await addRule("new_issue");
    await run(); // first run sets the starting point
    await ingest([browserError("Payment widget failed to mount")]);
    const r = await run();
    expect(r).toMatchObject({ ran: true, fired: 1, errors: [] });
    expect(received).toHaveLength(1);
    const hook = received[0];
    expect(hook.body).toMatchObject({ event: "alert", kind: "new_issue" });
    expect(hook.body.title).toContain("Payment widget failed to mount");
    expect(hook.signature).toBe(`sha256=${createHmac("sha256", SECRET).update(hook.raw).digest("hex")}`);
    expect(JSON.parse(hook.raw).url).toMatch(/^http:\/\/monitor\.test\/issues\/[0-9a-f]{24}$/);

    // The same issue happening again is not new.
    await ingest([browserError("Payment widget failed to mount")]);
    expect((await run()).fired).toBe(0);
    expect(await db.store.alertEvents.countDocuments()).toBe(1);
  });

  it("new issue: more than five at once arrive as one summary", async () => {
    await addRule("new_issue");
    await run();
    await ingest(Array.from({ length: 7 }, (_, i) => browserError(`Distinct failure ${"abcdefg"[i]}`)));
    await run();
    expect(received).toHaveLength(1);
    expect(received[0].body.title).toContain("7 issues");
  });

  it("issue came back: alerts when a resolved issue happens again", async () => {
    await addRule("reopened_issue");
    await ingest([browserError("flaky", { ts: Date.now() - 30 * MIN })]);
    await db.store.issues.updateOne({}, { $set: { status: "resolved", resolvedAt: ago(20 * MIN) } });
    await run();
    await ingest([browserError("flaky")]);
    await run();
    expect(received.map((h) => h.body.kind)).toEqual(["reopened_issue"]);
  });

  it("error spike: needs the minimum count and a jump over the usual rate", async () => {
    await addRule("error_spike", { params: { windowMinutes: 5, minCount: 20, factor: 3 } });
    await ingest(Array.from({ length: 10 }, () => browserError("burst")));
    expect((await run()).fired).toBe(0);
    await ingest(Array.from({ length: 15 }, () => browserError("burst")));
    expect((await run()).fired).toBe(1);
    expect(received[0].body.title).toBe("Error spike: 25 errors in 5 min");
  });

  it("error spike: a steady high rate is not a spike", async () => {
    await addRule("error_spike", { params: { windowMinutes: 5, minCount: 20, factor: 3 } });
    // About 60 per 5 minutes all of the last hour, then 25 now: below 3× usual.
    await ingest(Array.from({ length: 720 }, (_, i) => browserError("steady", { ts: Date.now() - 5 * MIN - (i * HOUR) / 720 })));
    await ingest(Array.from({ length: 25 }, () => browserError("steady")));
    expect((await run()).fired).toBe(0);
  });

  it("slow pages: needs enough samples over the limit", async () => {
    await addRule("vital_regression", { params: { vital: "LCP", threshold: 4000, windowMinutes: 30, minSamples: 20 } });
    await ingest(Array.from({ length: 10 }, () => vital("LCP", 6000)));
    expect((await run()).fired).toBe(0);
    await ingest(Array.from({ length: 15 }, () => vital("LCP", 6000)));
    expect((await run()).fired).toBe(1);
    expect(received[0].body.title).toContain("LCP p75");
  });

  it("failing upstream call: alerts per call over the failure share", async () => {
    await addRule("upstream_failing", { params: { windowMinutes: 10, minCalls: 10, failurePercent: 20 } });
    await ingest([...Array.from({ length: 6 }, () => upstreamCall("Payments: charge", false)), ...Array.from({ length: 6 }, () => upstreamCall("Payments: charge", true)), ...Array.from({ length: 12 }, () => upstreamCall("Search: query", true))]);
    await run();
    expect(received.map((h) => h.body.title)).toEqual(["Failing upstream call: Payments: charge"]);
  });

  it("bad release: compares the new release with the previous one", async () => {
    await addRule("bad_release");
    // Release names unused by other tests: ingest remembers in memory which
    // releases it has recorded, and the database is emptied between tests.
    const healthy = Array.from({ length: 60 }, (_, i) => ({ type: "pageview", appId: "shop", env: "production", release: "7.0.0", url: "/", ts: Date.now() - 20 * MIN, sessionId: sid(i + 1), data: {} }));
    await ingest([...healthy, browserError("old bug", { release: "7.0.0", ts: Date.now() - 20 * MIN, sessionId: sid(1) })]);
    await db.store.deploys.updateOne({ release: "7.0.0" }, { $set: { firstSeenAt: ago(20 * MIN) } });
    const bad = Array.from({ length: 60 }, (_, i) => ({ type: "pageview", appId: "shop", env: "production", release: "7.1.0", url: "/", sessionId: sid(1000 + i), ts: Date.now(), data: {} }));
    await ingest([...bad, ...Array.from({ length: 15 }, (_, i) => browserError("new bug", { release: "7.1.0", sessionId: sid(1000 + i) }))]);
    await run();
    const alert = received.find((h) => h.body.kind === "bad_release");
    expect(alert?.body.title).toBe("Bad release: 7.1.0 (shop, production)");
  });

  it("respects the cooldown per subject", async () => {
    await addRule("vital_regression", { params: { vital: "LCP", threshold: 4000, windowMinutes: 30, minSamples: 5 }, cooldownMinutes: 60 });
    await ingest(Array.from({ length: 10 }, () => vital("LCP", 7000)));
    expect((await run()).fired).toBe(1);
    expect((await run()).fired).toBe(0);
  });

  it("skips disabled rules", async () => {
    await addRule("new_issue", { enabled: false });
    await run();
    await ingest([browserError("unseen")]);
    expect((await run()).rules).toBe(0);
    expect(received).toHaveLength(0);
  });

  it("records failed deliveries in the history", async () => {
    await db.store.alertChannels.updateOne({ _id: channelId }, { $set: { url: "http://127.0.0.1:9/closed" } });
    await addRule("new_issue");
    await run();
    await ingest([browserError("nobody hears this")]);
    await run();
    const event = await db.store.alertEvents.findOne();
    expect(event?.deliveries[0]).toMatchObject({ ok: false, type: "webhook" });
    expect((await db.store.alertChannels.findOne({ _id: channelId }))?.lastDelivery?.ok).toBe(false);
  });

  it("runs one check at a time", async () => {
    await addRule("new_issue");
    const results = await Promise.all([runAlertChecks({}), runAlertChecks({}), runAlertChecks({})]);
    expect(results.filter((r) => r.ran)).toHaveLength(1);
  });
});
