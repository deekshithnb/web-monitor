// Whether server fetch calls were answered from the Next.js data cache, from
// the `next.fetch.cache_status` and `next.fetch.cache_reason` attributes
// Next.js puts on every fetch span: "hit" (from the cache), "miss" (the
// service was called and the answer stored) or "skip" (caching off for that
// call). Plain explanations for the Requests pages, so a slow server can be
// traced to data that is fetched on every request.

export const CACHE_STATUS_ATTR = "next.fetch.cache_status";
export const CACHE_REASON_ATTR = "next.fetch.cache_reason";

export type CacheStatus = "hit" | "miss" | "skip";

export const CACHE_STATUS_LABEL: Record<CacheStatus, string> = {
  hit: "Served from the cache",
  miss: "Called the service (cache empty or expired)",
  skip: "Caching off",
};

/** Counts of calls with a cache status; `hitRate` is null when none had one. */
export type CacheCounts = { hit: number; miss: number; skip: number; measured: number; hitRate: number | null };

export function cacheCounts(hit = 0, miss = 0, skip = 0): CacheCounts {
  const measured = hit + miss + skip;
  return { hit, miss, skip, measured, hitRate: measured ? hit / measured : null };
}

/** What Next.js's cache reason means, in plain words. */
export function explainCacheReason(reason: string): string {
  const r = reason.trim();
  const revalidate = /^revalidate: (\d+|false)$/.exec(r);
  if (revalidate) {
    if (revalidate[1] === "0") return "`revalidate: 0` turns caching off for this call.";
    if (revalidate[1] === "false") return "Cached until it is revalidated on purpose (`revalidate: false`).";
    return `Cached for ${revalidate[1]} seconds (\`revalidate: ${revalidate[1]}\`), then fetched again.`;
  }
  if (r === "cache: no-store") return "The call sets `cache: 'no-store'`, so it always goes to the service.";
  if (r === "cache: force-cache") return "Cached because the call sets `cache: 'force-cache'`.";
  if (r === "noStore call") return "The page opted out of caching (it calls `connection()` or `noStore()`), so nothing it fetches is cached.";
  if (r === "auto no cache") return "The page is dynamic (it reads cookies, headers or search params), so its fetches are not cached unless they ask to be.";
  if (r === "auto cache") return "Cached by default.";
  const segment = /^fetchCache = (.+)$/.exec(r);
  if (segment) {
    return segment[1].includes("no-store")
      ? `The route's \`fetchCache = '${segment[1]}'\` setting turns caching off.`
      : `Cached because of the route's \`fetchCache = '${segment[1]}'\` setting.`;
  }
  return r;
}

/** Fewer measured calls than this and no advice is given. */
const MIN_MEASURED = 10;

/** One piece of advice when most calls skip or miss the cache; null when caching looks fine. */
export function cacheAdvice(counts: CacheCounts, topSkipReason?: string): string | null {
  if (counts.measured < MIN_MEASURED) return null;
  if (counts.skip / counts.measured >= 0.5) {
    const why = topSkipReason ? ` ${explainCacheReason(topSkipReason)}` : "";
    return `Most of these calls skip the cache.${why} If the data is the same for every visitor (products, categories, content), cache it: add \`next: { revalidate: 300 }\` to the fetch, or wrap the data function in \`'use cache'\`. Don't cache calls that return one visitor's data, such as the cart or account.`;
  }
  if (counts.miss / counts.measured >= 0.5) {
    return "Most of these calls miss the cache: entries expire before they are reused. A longer `revalidate`, or revalidating by tag when the data changes, would let more requests be answered from the cache.";
  }
  return null;
}
