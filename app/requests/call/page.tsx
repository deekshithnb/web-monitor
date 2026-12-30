import Link from "next/link";
import { notFound } from "next/navigation";
import { FilterBar } from "@/components/FilterBar";
import { Time } from "@/components/TimeProvider";
import { BackLink, BarChart, Breakdown, FactCard, Header, StorageError } from "@/components/ui";
import { listFilterOptions, NO_FILTER_OPTIONS, type FilterOptions } from "@/lib/db";
import { CACHE_STATUS_LABEL, explainCacheReason } from "@/lib/fetch-cache";
import { formatBucket, formatCount, formatMs, formatPercent } from "@/lib/format";
import { getCall, parseRequestParams, requestsHref, type CallDetail } from "@/lib/requests";

export const dynamic = "force-dynamic";
export const metadata = { title: "Upstream call" };

export default async function CallPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const p = parseRequestParams(await searchParams);
  const name = p.name;
  if (!name) notFound();
  let data: CallDetail | null = null;
  let options: FilterOptions = NO_FILTER_OPTIONS;
  let loadError: string | null = null;
  try {
    [data, options] = await Promise.all([getCall({ ...p, name }), listFilterOptions()]);
  } catch (err) {
    console.error("Failed to load upstream call:", err);
    loadError = err instanceof Error ? err.message : String(err);
  }

  return (
    <div className="shell">
      <Header current="/requests" />
      <BackLink href={requestsHref(p)}>All calls</BackLink>
      <h2 className="issue-heading">{name}</h2>
      <FilterBar filters={p.filters} options={options} hidden={{ name, sort: p.sort, q: p.q }} />
      {data ? (
        <CallBody d={data} range={p.filters.range} />
      ) : loadError ? (
        <StorageError message={loadError} />
      ) : (
        <p className="card empty">No calls named “{name}” in this time range and environment.</p>
      )}
    </div>
  );
}

function CallBody({ d, range }: { d: CallDetail; range: Parameters<typeof formatBucket>[0] }) {
  const { stats } = d;
  return (
    <>
      <section className="grid" aria-label="Summary">
        <FactCard label="Calls" value={formatCount(stats.calls)} />
        <FactCard label="Failed" value={`${formatCount(stats.failures)} (${formatPercent(stats.failureRate)})`} />
        <FactCard label="Median" value={formatMs(stats.p50)} />
        <FactCard label="p75" value={formatMs(stats.p75)} />
        <FactCard label="p95" value={formatMs(stats.p95)} />
        <FactCard label="Slowest" value={formatMs(stats.maxMs)} />
        {d.host ? <FactCard label="Service" value={d.host} /> : null}
        {stats.cache.hitRate !== null ? <FactCard label="Served from cache" value={formatPercent(stats.cache.hitRate)} /> : null}
      </section>

      {stats.cache.measured ? <CacheSection d={d} /> : null}

      <div className="two-col">
        <section className="card">
          <h2>Calls over time</h2>
          <BarChart buckets={d.chart} label="Calls over time" formatBucket={formatBucket(range)} />
        </section>
        <section className="card">
          <h2>p95 duration over time</h2>
          <BarChart buckets={d.p95Chart} label="p95 duration over time" formatBucket={formatBucket(range)} formatValue={formatMs} />
        </section>
      </div>

      {d.reasons.length ? (
        <section className="grid breakdowns section" aria-label="Failure reasons">
          <Breakdown title="Failure reasons" rows={d.reasons} total={stats.failures} />
        </section>
      ) : null}

      <CallTable title="Slowest calls" calls={d.slowest} empty="No calls in this time range." />
      <CallTable title="Recent failures" calls={d.failures} empty="No failed calls in this time range." />
    </>
  );
}

/** Whether this call was answered from the Next.js data cache, and why or why not. */
function CacheSection({ d }: { d: CallDetail }) {
  const { cache } = d.stats;
  const rows = (["hit", "miss", "skip"] as const).map((status) => ({ status, n: cache[status] })).filter((r) => r.n);
  return (
    <section className="card section cache-section">
      <h2>
        Caching <span className="muted">{formatCount(cache.measured)} fetch calls with cache information</span>
      </h2>
      <ul className="breakdown">
        {rows.map((r) => (
          <li key={r.status}>
            <div className="breakdown-row">
              <span>{CACHE_STATUS_LABEL[r.status]}</span>
              <span className="num muted">
                {formatCount(r.n)} · {formatPercent(r.n / cache.measured)}
              </span>
            </div>
            <div className="meter">
              <span className={`cache-${r.status}`} style={{ width: formatPercent(r.n / cache.measured) }} />
            </div>
          </li>
        ))}
      </ul>
      {d.cacheReasons.length ? (
        <>
          <div className="stat-label cache-why">Why</div>
          <ul className="cache-reasons">
            {d.cacheReasons.map((r) => (
              <li key={`${r.status}|${r.reason}`}>
                <span className={`badge ${r.status === "hit" ? "good" : r.status === "miss" ? "warn" : "poor"}`}>{r.status}</span>{" "}
                <Rich text={r.reason ? explainCacheReason(r.reason) : "No reason recorded."} />{" "}
                <span className="muted num">
                  {formatCount(r.count)} {r.count === 1 ? "call" : "calls"}
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {d.cacheAdvice ? (
        <p className="cache-advice">
          <Rich text={d.cacheAdvice} />
        </p>
      ) : null}
    </section>
  );
}

/** Text with `code` spans. */
function Rich({ text }: { text: string }) {
  return (
    <>
      {text.split(/(`[^`]+`)/).map((part, i) =>
        part.startsWith("`") && part.endsWith("`") && part.length > 2 ? <code key={i}>{part.slice(1, -1)}</code> : part,
      )}
    </>
  );
}

function CallTable({ title, calls, empty }: { title: string; calls: CallDetail["slowest"]; empty: string }) {
  return (
    <section className="card section">
      <h2>{title}</h2>
      {calls.length ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Time</th>
                <th className="num">Duration</th>
                <th className="num">Status</th>
                <th className="issue-col">Request</th>
              </tr>
            </thead>
            <tbody>
              {calls.map((c, i) => {
                const failed = !c.ok || (c.httpStatus ?? 0) >= 500;
                const reason = c.attrs?.["web_monitor.failure_reason"] ?? c.attrs?.reason;
                return (
                  <tr key={`${c.spanId}-${i}`}>
                    <td className="nowrap muted">{<Time at={c.ts} />}</td>
                    <td className="num">{formatMs(c.durationMs)}</td>
                    <td className="num">
                      <span className={`badge ${failed ? "poor" : "good"}`}>
                        {/* A timeout or GraphQL error can come with status 200; show why it failed instead. */}
                        {failed && !((c.httpStatus ?? 0) >= 400) ? String(reason ?? "failed") : (c.httpStatus ?? "ok")}
                      </span>
                    </td>
                    <td>
                      {c.traceId ? <Link href={`/traces/${c.traceId}`}>{c.request ?? "Open trace"}</Link> : <span className="muted">No trace</span>}
                      {c.message ? <div className="muted issue-meta">{c.message}</div> : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="empty">{empty}</p>
      )}
    </section>
  );
}
