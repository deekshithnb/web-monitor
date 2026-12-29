import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseFilters } from "@/lib/filters";
import { getHome } from "@/lib/home";
import { flushIngestNotes, getIngestStatus } from "@/lib/ingest-status";
import { getOverview } from "@/lib/overview";
import { HOUR, useTestDb } from "../helpers/db";
import { browserError, ingest, pageview, vital } from "../helpers/seed";

// The top of the Overview on real data: figures against the previous
// period, sparklines, issues that need attention, when data last arrived,
// and the ingest answers the data-flow check reads.

vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), after: vi.fn() }));

const db = useTestDb("home");
beforeEach(() => db.clear());

const network = (ok: boolean, ts?: number) => ({ ...pageview({ ts }), type: "network", data: { target: "/api/cart", status: ok ? 200 : 502, duration: 120 } });

describe("Overview top", () => {
  it("compares this period with the one before and lists what needs attention", async () => {
    const earlier = Date.now() - 30 * HOUR;
    await ingest([
      // The previous 24 hours: 2 page views, a faster site.
      pageview({ ts: earlier }),
      pageview({ ts: earlier }),
      vital("LCP", 2000, { ts: earlier }),
      vital("TTFB", 500, { ts: earlier }),
      network(true, earlier),
      // This period: 4 page views, slower, errors and a failing request.
      ...Array.from({ length: 4 }, () => pageview()),
      vital("LCP", 3300),
      vital("TTFB", 2800),
      ...Array.from({ length: 5 }, () => browserError("cart is undefined", { url: "/products/elf-bar" })),
      network(true),
      network(true),
      network(false),
    ]);
    const filters = parseFilters({ range: "24h" });
    const home = await getHome(filters, await getOverview(filters));

    expect(home.current).toMatchObject({ pageViews: 4, browserErrors: 5, networkCalls: 3, failedNetwork: 1, lcp: 3300, ttfb: 2800 });
    expect(home.previous).toMatchObject({ pageViews: 2, browserErrors: 0, networkCalls: 1, failedNetwork: 0, lcp: 2000, ttfb: 500 });
    expect(home.spark.views.reduce((a, v) => a + v, 0)).toBe(4);
    expect(home.spark.errors.reduce((a, v) => a + v, 0)).toBe(5);
    expect(home.spark.failed.reduce((a, v) => a + v, 0)).toBe(1);

    expect(home.status).toMatchObject({ headline: "Pages load slowly", rating: "poor" });
    expect(home.status.details).toEqual(["server takes 2.80 s", "1 new issue", "traffic up 100%"]);
    expect(home.attention[0]).toMatchObject({ rating: "poor", title: "Server is slow to respond" });
    const newIssue = home.attention.find((a) => a.title === "New issue: Error: cart is undefined")!;
    expect(newIssue).toMatchObject({ rating: "poor", detail: "/products/elf-bar · 5 times", action: "Open issue" });
    expect(newIssue.href).toMatch(/^\/issues\/[0-9a-f]{24}$/);

    expect(home.health.deductions.map((d) => d.label)).toContain("browser errors");
    expect(home.received!.getTime()).toBeGreaterThan(Date.now() - 60_000);
    expect(home.quiet).toBe(false);
  });

  it("is quiet without data", async () => {
    const filters = parseFilters({ range: "1h" });
    const home = await getHome(filters, await getOverview(filters));
    expect(home.received).toBeNull();
    expect(home.quiet).toBe(true);
    expect(home.status.headline).toBe("No data in this time range");
    expect(home.attention).toEqual([]);
  });
});

describe("ingest answers for the data-flow check", () => {
  const KEY = "test-ingest-key";
  beforeEach(() => vi.stubEnv("INGEST_KEY", KEY));
  afterEach(() => vi.unstubAllEnvs());

  it("records accepted batches by sender and refused ones by reason", async () => {
    const { POST } = await import("@/app/api/ingest/route");
    const send = (headers: Record<string, string>, body: string) => POST(new Request("http://monitor.test/api/ingest", { method: "POST", headers, body }));
    const batch = JSON.stringify([pageview()]);
    expect((await send({ "X-Web-Monitor-Key": KEY }, batch)).status).toBe(202);
    expect((await send({}, JSON.stringify({ key: KEY, events: [pageview()] }))).status).toBe(202);
    expect((await send({ "X-Web-Monitor-Key": "nope" }, batch)).status).toBe(401);
    expect((await send({ "X-Web-Monitor-Key": "nope" }, batch)).status).toBe(401);
    expect((await send({ "X-Web-Monitor-Key": KEY }, "not json")).status).toBe(400);
    await flushIngestNotes();
    const status = await getIngestStatus();
    expect(status["accepted-site"]?.count).toBe(1);
    expect(status["accepted-direct"]?.count).toBe(1);
    expect(status["wrong-key"]?.count).toBe(2);
    expect(status["bad-json"]?.count).toBe(1);
    expect(status["wrong-key"]!.lastAt.getTime()).toBeGreaterThan(Date.now() - 60_000);
  });

  it("records refusals while INGEST_KEY is missing in production", async () => {
    vi.stubEnv("INGEST_KEY", "");
    vi.stubEnv("NODE_ENV", "production");
    const { POST } = await import("@/app/api/ingest/route");
    expect((await POST(new Request("http://monitor.test/api/ingest", { method: "POST", body: "[]" }))).status).toBe(503);
    await flushIngestNotes();
    expect((await getIngestStatus())["no-key"]?.count).toBe(1);
  });
});

describe("ingest answers not written yet", () => {
  it("are included when the checklist reads them", async () => {
    const { noteIngest } = await import("@/lib/ingest-status");
    const t = new Date();
    noteIngest("too-large", t);
    noteIngest("too-large", t);
    noteIngest("too-large", t);
    // The first is written straight away, the other two wait for the next write.
    expect((await getIngestStatus())["too-large"]?.count).toBeGreaterThanOrEqual(2);
    await flushIngestNotes();
    expect((await getIngestStatus())["too-large"]?.count).toBe(3);
  });
});
