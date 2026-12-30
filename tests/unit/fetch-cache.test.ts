import { describe, expect, it } from "vitest";
import { cacheAdvice, cacheCounts, explainCacheReason } from "@/lib/fetch-cache";

// Next.js data cache results on the Requests pages: plain explanations of
// the cache reasons, and advice when most calls skip or miss the cache.

describe("cache reasons in plain words", () => {
  it("explains every reason Next.js gives", () => {
    expect(explainCacheReason("revalidate: 300")).toBe("Cached for 300 seconds (`revalidate: 300`), then fetched again.");
    expect(explainCacheReason("revalidate: 0")).toBe("`revalidate: 0` turns caching off for this call.");
    expect(explainCacheReason("revalidate: false")).toContain("revalidated on purpose");
    expect(explainCacheReason("cache: no-store")).toContain("always goes to the service");
    expect(explainCacheReason("cache: force-cache")).toContain("force-cache");
    expect(explainCacheReason("noStore call")).toContain("opted out of caching");
    expect(explainCacheReason("auto no cache")).toContain("reads cookies, headers or search params");
    expect(explainCacheReason("auto cache")).toBe("Cached by default.");
    expect(explainCacheReason("fetchCache = force-no-store")).toBe("The route's `fetchCache = 'force-no-store'` setting turns caching off.");
    expect(explainCacheReason("fetchCache = default-cache")).toBe("Cached because of the route's `fetchCache = 'default-cache'` setting.");
    expect(explainCacheReason("something new")).toBe("something new");
  });
});

describe("cache counts and advice", () => {
  it("works out the share served from the cache", () => {
    expect(cacheCounts(3, 1, 6)).toEqual({ hit: 3, miss: 1, skip: 6, measured: 10, hitRate: 0.3 });
    expect(cacheCounts()).toEqual({ hit: 0, miss: 0, skip: 0, measured: 0, hitRate: null });
  });

  it("advises caching when most calls skip it, with the main reason", () => {
    const advice = cacheAdvice(cacheCounts(1, 1, 18), "auto no cache")!;
    expect(advice).toMatch(/^Most of these calls skip the cache\. The page is dynamic/);
    expect(advice).toContain("`next: { revalidate: 300 }`");
    expect(advice).toContain("Don't cache calls that return one visitor's data");
  });

  it("points at short cache lifetimes when most calls miss", () => {
    expect(cacheAdvice(cacheCounts(2, 10, 0))).toContain("entries expire before they are reused");
  });

  it("says nothing when caching works or there is too little data", () => {
    expect(cacheAdvice(cacheCounts(18, 2, 0))).toBeNull();
    expect(cacheAdvice(cacheCounts(0, 0, 5), "cache: no-store")).toBeNull();
  });
});
