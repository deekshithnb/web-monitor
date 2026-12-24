import Link from "next/link";
import { AutoRefresh } from "@/components/AutoRefresh";
import { CsvButton } from "@/components/CsvButton";
import { FilterBar } from "@/components/FilterBar";
import { Time } from "@/components/TimeProvider";
import { Header, StorageError } from "@/components/ui";
import { listFilterOptions, NO_FILTER_OPTIONS, type FilterOptions } from "@/lib/db";
import { formatCount, formatMs } from "@/lib/format";
import {
  listTraces,
  MIN_DURATIONS,
  PAGE_SIZE,
  parseTraceParams,
  SORT_OPTIONS,
  type TraceList,
  type TraceListParams,
} from "@/lib/traces";

export const dynamic = "force-dynamic";
export const metadata = { title: "Traces" };

function tracesHref(p: TraceListParams, page: number) {
  const params = new URLSearchParams();
  const values: Record<string, string> = {
    range: p.filters.range,
    env: p.filters.env,
    release: p.filters.release,
    q: p.q,
    status: p.failedOnly ? "failed" : "all",
    min: String(p.minMs),
    sort: p.sort,
    page: String(page),
  };
  const defaults: Record<string, string> = { range: "24h", env: "all", release: "all", q: "", status: "all", min: "0", sort: "recent", page: "1" };
  for (const [k, v] of Object.entries(values)) if (v !== defaults[k]) params.set(k, v);
  const qs = params.toString();
  return qs ? `/traces?${qs}` : "/traces";
}

export default async function TracesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const p = parseTraceParams(await searchParams);
  let data: TraceList | null = null;
  let options: FilterOptions = NO_FILTER_OPTIONS;
  let loadError: string | null = null;
  try {
    [data, options] = await Promise.all([listTraces(p), listFilterOptions()]);
  } catch (err) {
    console.error("Failed to load traces:", err);
    loadError = err instanceof Error ? err.message : String(err);
  }

  return (
    <div className="shell">
      <Header current="/traces" />
      <FilterBar filters={p.filters} options={options}>
        <label>
          <span className="muted">Status</span>
          <select name="status" defaultValue={p.failedOnly ? "failed" : "all"}>
            <option value="all">All</option>
            <option value="failed">Failed</option>
          </select>
        </label>
        <label>
          <span className="muted">Duration</span>
          <select name="min" defaultValue={String(p.minMs)}>
            {MIN_DURATIONS.map((ms) => (
              <option key={ms} value={ms}>
                {ms ? `≥ ${formatMs(ms)}` : "Any"}
              </option>
            ))}
          </select>
        </label>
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
          <input type="search" name="q" defaultValue={p.q} placeholder="Route, e.g. /product" />
        </label>
        <AutoRefresh />
      </FilterBar>

      {data ? <TraceTable data={data} p={p} /> : <StorageError message={loadError} />}
    </div>
  );
}

function TraceTable({ data, p }: { data: TraceList; p: TraceListParams }) {
  const pages = Math.max(1, Math.ceil(data.total / PAGE_SIZE));
  return (
    <section className="card">
      <h2>
        Requests <span className="muted">{formatCount(data.total)}</span>
        <CsvButton name="traces" />
      </h2>
      {data.requests.length ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th className="issue-col">Request</th>
                <th className="num">Duration</th>
                <th className="num">Status</th>
                <th className="num hide-narrow">Spans</th>
                <th className="num">Errors</th>
                <th className="hide-narrow">Time</th>
              </tr>
            </thead>
            <tbody>
              {data.requests.map((r, i) => {
                const failed = !r.ok || (r.httpStatus ?? 0) >= 500;
                return (
                  <tr key={r.traceId ?? i}>
                    <td>
                      {r.traceId ? (
                        <Link href={`/traces/${r.traceId}`} className="issue-title">
                          {r.name}
                        </Link>
                      ) : (
                        r.name
                      )}
                      <div className="muted issue-meta">
                        <span>{r.env}</span>
                        {r.release ? <span>release {r.release}</span> : null}
                      </div>
                    </td>
                    <td className="num">{formatMs(r.durationMs)}</td>
                    <td className="num">
                      <span className={`badge ${failed ? "poor" : "good"}`}>{r.httpStatus ?? (r.ok ? "ok" : "error")}</span>
                    </td>
                    <td className="num hide-narrow">{formatCount(r.spans)}</td>
                    <td className="num">{r.errors ? <span className="badge poor">{r.errors}</span> : "0"}</td>
                    <td className="nowrap muted hide-narrow">{<Time at={r.ts} />}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="empty">
          No traced requests in this time range. Requests appear here once the site sends OpenTelemetry spans (see the
          integration guide).
        </p>
      )}

      {pages > 1 ? (
        <nav className="pager" aria-label="Pages">
          {p.page > 1 ? <Link href={tracesHref(p, p.page - 1)}>Previous</Link> : <span />}
          <span className="muted">
            Page {p.page} of {pages}
          </span>
          {p.page < pages ? <Link href={tracesHref(p, p.page + 1)}>Next</Link> : <span />}
        </nav>
      ) : null}
    </section>
  );
}
