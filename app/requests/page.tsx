import Link from "next/link";
import { CsvButton } from "@/components/CsvButton";
import { FilterBar } from "@/components/FilterBar";
import { Time } from "@/components/TimeProvider";
import { BarChart, Header, Stat, StorageError } from "@/components/ui";
import { listFilterOptions, NO_FILTER_OPTIONS, type FilterOptions } from "@/lib/db";
import { formatBucket, formatCount, formatMs, formatPercent } from "@/lib/format";
import { callHref, listCalls, parseRequestParams, SORT_OPTIONS, type CallList, type RequestParams } from "@/lib/requests";

export const dynamic = "force-dynamic";
export const metadata = { title: "Requests" };

export default async function RequestsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const p = { ...parseRequestParams(await searchParams), name: undefined };
  let data: CallList | null = null;
  let options: FilterOptions = NO_FILTER_OPTIONS;
  let loadError: string | null = null;
  try {
    [data, options] = await Promise.all([listCalls(p), listFilterOptions()]);
  } catch (err) {
    console.error("Failed to load requests:", err);
    loadError = err instanceof Error ? err.message : String(err);
  }

  return (
    <div className="shell">
      <Header current="/requests" />
      <FilterBar filters={p.filters} options={options}>
        <label>
          <span className="muted">Sort</span>
          <select name="sort" defaultValue={p.sort}>
            {SORT_OPTIONS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="grow">
          <span className="muted">Search</span>
          <input type="search" name="q" defaultValue={p.q} placeholder="Call name, e.g. Magento" />
        </label>
      </FilterBar>
      {data ? <RequestsBody data={data} p={p} /> : <StorageError message={loadError} />}
    </div>
  );
}

function RequestsBody({ data, p }: { data: CallList; p: RequestParams }) {
  const { total } = data;
  return (
    <>
      <section className="grid" aria-label="Summary">
        <Stat label="Upstream calls" value={formatCount(total.calls)} sub={`${formatCount(data.names)} different calls`} />
        <Stat
          label="Failed"
          value={formatCount(total.failures)}
          sub={total.calls ? `${formatPercent(total.failureRate)} of calls` : undefined}
        />
        <Stat label="Duration p75" value={formatMs(total.p75)} sub={`median ${formatMs(total.p50)}`} />
        <Stat label="Duration p95" value={formatMs(total.p95)} sub={`slowest ${formatMs(total.maxMs)}`} />
        <Stat
          label="Served from cache"
          title="Server fetch calls Next.js answered from its data cache instead of calling the service"
          value={total.cache.hitRate === null ? "—" : formatPercent(total.cache.hitRate)}
          sub={total.cache.measured ? `${formatCount(total.cache.hit)} of ${formatCount(total.cache.measured)} fetch calls` : "No cache information yet"}
        />
      </section>

      <section className="card section">
        <h2>Calls over time</h2>
        {total.calls ? (
          <BarChart buckets={data.chart} label="Upstream calls over time" formatBucket={formatBucket(p.filters.range)} />
        ) : (
          <p className="empty">
            No upstream calls in this time range. The site&apos;s server-side fetch calls appear here once its
            instrumentation.ts sends traces; traceUpstream() can give a call a clearer name (see the integration guide).
          </p>
        )}
      </section>

      {data.calls.length ? (
        <section className="card">
          <h2>
            Calls <span className="muted">{formatCount(data.names)}</span>
            <CsvButton name="requests" />
          </h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th className="issue-col">Call</th>
                  <th className="num">Calls</th>
                  <th className="num">Failed</th>
                  <th className="num hide-narrow">p75</th>
                  <th className="num">p95</th>
                  <th className="num hide-narrow" title="Share of calls Next.js answered from its data cache">
                    From cache
                  </th>
                  <th className="hide-narrow">Last call</th>
                </tr>
              </thead>
              <tbody>
                {data.calls.map((c) => (
                  <tr key={c.name}>
                    <td>
                      <Link href={callHref(p, c.name)} className="issue-title">
                        {c.name}
                      </Link>
                      {c.host ? <div className="muted issue-meta">{c.host}</div> : null}
                    </td>
                    <td className="num">{formatCount(c.calls)}</td>
                    <td className="num">
                      {c.failures ? <span className="badge poor">{formatPercent(c.failureRate)}</span> : "0"}
                    </td>
                    <td className="num hide-narrow">{formatMs(c.p75)}</td>
                    <td className="num">{formatMs(c.p95)}</td>
                    <td className="num hide-narrow">{c.cache.hitRate === null ? <span className="muted">—</span> : formatPercent(c.cache.hitRate)}</td>
                    <td className="nowrap muted hide-narrow">{c.lastSeen ? <Time at={c.lastSeen} /> : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </>
  );
}
