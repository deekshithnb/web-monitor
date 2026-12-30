import { beforeEach, describe, expect, it } from "vitest";
import { normalize, writeBatch } from "@/lib/ingest";
import { getCall, listCalls, parseRequestParams } from "@/lib/requests";
import { useTestDb } from "../helpers/db";

// A storefront's server-side fetch calls (traced by Next.js) on the Requests
// page, without traceUpstream() in the site's code.

const db = useTestDb("upstream_fetch");
beforeEach(() => db.clear());

const TRACE = "b".repeat(32);
let n = 0;
const spanId = () => (++n).toString(16).padStart(16, "0");
const fetchSpan = (status: number, extra: Record<string, unknown> = {}) => ({
  kind: "span",
  app: "shop",
  env: "production",
  ts: Date.now(),
  data: {
    traceId: TRACE,
    spanId: spanId(),
    name: "fetch POST https://mage.shop.test/graphql",
    spanKind: "client",
    durationMs: 400,
    ok: status < 400,
    httpStatus: status,
    attrs: { "http.url": "https://mage.shop.test/graphql", "http.method": "POST", "net.peer.name": "mage.shop.test", "next.span_type": "AppRender.fetch" },
    ...extra,
  },
});
const send = (items: unknown[]) => writeBatch(normalize(items, { source: "server" }));

describe("server fetch calls on the Requests page", () => {
  it("lists them by method, host and path, with failures and the service", async () => {
    await send([fetchSpan(200), fetchSpan(200), fetchSpan(502)]);
    const list = await listCalls(parseRequestParams({ range: "24h" }));
    expect(list.calls).toHaveLength(1);
    expect(list.calls[0]).toMatchObject({ name: "POST mage.shop.test/graphql", host: "mage.shop.test", calls: 3, failures: 1 });
    const detail = await getCall({ ...parseRequestParams({ range: "24h" }), name: "POST mage.shop.test/graphql" });
    expect(detail?.host).toBe("mage.shop.test");
  });

  it("counts a fetch inside traceUpstream() once, even when its parent arrives in a later batch", async () => {
    const parent = spanId();
    await send([fetchSpan(200, { parentSpanId: parent })]);
    expect((await listCalls(parseRequestParams({ range: "24h" }))).calls.map((c) => c.name)).toEqual(["POST mage.shop.test/graphql"]);
    await send([
      {
        kind: "span",
        app: "shop",
        env: "production",
        ts: Date.now(),
        data: { traceId: TRACE, spanId: parent, name: "Magento: getCart", spanKind: "client", durationMs: 420, upstream: true, attrs: { "server.address": "mage.shop.test" } },
      },
    ]);
    const after = await listCalls(parseRequestParams({ range: "24h" }));
    expect(after.calls.map((c) => [c.name, c.calls])).toEqual([["Magento: getCart", 1]]);
  });
});

describe("Next.js data cache on the Requests pages", () => {
  const cached = (status: string, reason: string) => {
    const item = fetchSpan(200);
    Object.assign(item.data.attrs, { "next.fetch.cache_status": status, "next.fetch.cache_reason": reason });
    return item;
  };

  it("shows the share served from the cache, why, and what to change", async () => {
    await send([
      ...Array.from({ length: 2 }, () => cached("hit", "revalidate: 300")),
      ...Array.from({ length: 9 }, () => cached("skip", "auto no cache")),
      cached("skip", "cache: no-store"),
      // Calls without cache information (traceUpstream, older data) don't count.
      fetchSpan(200),
    ]);
    const list = await listCalls(parseRequestParams({ range: "24h" }));
    expect(list.total.cache).toEqual({ hit: 2, miss: 0, skip: 10, measured: 12, hitRate: 2 / 12 });
    expect(list.calls[0].cache.hitRate).toBeCloseTo(2 / 12);

    const call = (await getCall({ ...parseRequestParams({ range: "24h" }), name: "POST mage.shop.test/graphql" }))!;
    expect(call.cacheReasons).toEqual([
      { status: "skip", reason: "auto no cache", count: 9 },
      { status: "hit", reason: "revalidate: 300", count: 2 },
      { status: "skip", reason: "cache: no-store", count: 1 },
    ]);
    expect(call.cacheAdvice).toMatch(/^Most of these calls skip the cache\. The page is dynamic/);
  });
});
