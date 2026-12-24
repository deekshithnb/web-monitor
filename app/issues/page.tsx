import Link from "next/link";
import { AutoRefresh } from "@/components/AutoRefresh";
import { TimeSeries } from "@/components/charts/TimeSeries";
import { CsvButton } from "@/components/CsvButton";
import { FilterBar } from "@/components/FilterBar";
import { Time } from "@/components/TimeProvider";
import { Header, StorageError } from "@/components/ui";
import { listFilterOptions, NO_FILTER_OPTIONS, type FilterOptions } from "@/lib/db";
import { formatCount } from "@/lib/format";
import {
  ISSUE_STATUSES,
  listIssues,
  PAGE_SIZE,
  parseIssueParams,
  SORT_OPTIONS,
  type IssueList,
  type IssueListParams,
} from "@/lib/issues";

export const dynamic = "force-dynamic";
export const metadata = { title: "Issues" };

/** Link to this page with some parameters changed; defaults are left out. */
function issuesHref(p: IssueListParams, changes: Partial<Record<"status" | "page", string>>) {
  const params = new URLSearchParams();
  const values: Record<string, string> = {
    range: p.filters.range,
    env: p.filters.env,
    release: p.filters.release,
    status: p.status,
    source: p.source,
    q: p.q,
    sort: p.sort,
    page: String(p.page),
    ...changes,
  };
  const defaults: Record<string, string> = { range: "24h", env: "all", release: "all", status: "open", source: "all", q: "", sort: "lastSeen", page: "1" };
  for (const [k, v] of Object.entries(values)) if (v !== defaults[k]) params.set(k, v);
  const qs = params.toString();
  return qs ? `/issues?${qs}` : "/issues";
}

export default async function IssuesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const p = parseIssueParams(await searchParams);
  let data: IssueList | null = null;
  let options: FilterOptions = NO_FILTER_OPTIONS;
  let loadError: string | null = null;
  try {
    [data, options] = await Promise.all([listIssues(p), listFilterOptions()]);
  } catch (err) {
    console.error("Failed to load issues:", err);
    loadError = err instanceof Error ? err.message : String(err);
  }

  return (
    <div className="shell">
      <Header current="/issues" />
      <FilterBar filters={p.filters} options={options} hidden={{ status: p.status }}>
        <label>
          <span className="muted">Source</span>
          <select name="source" defaultValue={p.source}>
            <option value="all">All</option>
            <option value="browser">Browser</option>
            <option value="server">Server</option>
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
          <input type="search" name="q" defaultValue={p.q} placeholder="Error message" />
        </label>
        <AutoRefresh />
      </FilterBar>

      {data ? <IssueTable data={data} p={p} /> : <StorageError message={loadError} />}
    </div>
  );
}

function IssueTable({ data, p }: { data: IssueList; p: IssueListParams }) {
  const totalAll = ISSUE_STATUSES.reduce((sum, s) => sum + data.statusCounts[s], 0);
  const tabs = [...ISSUE_STATUSES.map((s) => [s, data.statusCounts[s]] as const), ["all", totalAll] as const];
  const pages = Math.max(1, Math.ceil(data.total / PAGE_SIZE));

  return (
    <section className="card">
      <nav className="tabs" aria-label="Status">
        {tabs.map(([status, n]) => (
          <Link key={status} href={issuesHref(p, { status, page: "1" })} aria-current={p.status === status ? "page" : undefined}>
            {status[0].toUpperCase() + status.slice(1)} <span className="muted">{formatCount(n)}</span>
          </Link>
        ))}
        {data.issues.length ? <CsvButton name={`issues-${p.status}`} /> : null}
      </nav>

      <div className="dash-chart">
        <h3 className="chart-title">
          Errors over time{" "}
          <span className="muted">
            {formatCount(data.chart.series.reduce((sum, x) => sum + x.values.reduce<number>((a, v) => a + (v ?? 0), 0), 0))} in this
            view; follows the filters and the status tab; dashed lines are deploys
          </span>
        </h3>
        <TimeSeries
          times={data.chart.times}
          stepMs={data.chart.stepMs}
          markers={data.chart.markers}
          mode="stacked-bars"
          label="Error occurrences over time"
          series={data.chart.series.map((x) => ({ ...x, tone: x.source === "browser" ? "1" : "2" }))}
        />
      </div>

      {data.issues.length ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th className="issue-col">Issue</th>
                <th className="num">In range</th>
                <th className="num hide-narrow">All time</th>
                <th>Last seen</th>
                <th className="hide-narrow">First seen</th>
              </tr>
            </thead>
            <tbody>
              {data.issues.map((i) => (
                <tr key={i.id}>
                  <td>
                    <Link href={`/issues/${i.id}?range=${p.filters.range}`} className="issue-title">
                      {i.title}
                    </Link>
                    <div className="muted issue-meta">
                      <span className="badge no-data">{i.source}</span>
                      {i.status !== "open" ? <span className={`badge status-${i.status}`}>{i.status}</span> : null}
                      {i.firstSeen >= p.filters.from ? <span className="badge warn">new</span> : null}
                      <span>{i.env}</span>
                      {i.lastRoute ? <span className="truncate">{i.lastRoute}</span> : null}
                    </div>
                  </td>
                  <td className="num">{formatCount(i.inRange)}</td>
                  <td className="num hide-narrow">{formatCount(i.count)}</td>
                  <td className="nowrap muted">{<Time at={i.lastSeen} />}</td>
                  <td className="nowrap muted hide-narrow">{<Time at={i.firstSeen} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="empty">No {p.status === "all" ? "" : `${p.status} `}issues in this time range.</p>
      )}

      {pages > 1 ? (
        <nav className="pager" aria-label="Pages">
          {p.page > 1 ? <Link href={issuesHref(p, { page: String(p.page - 1) })}>Previous</Link> : <span />}
          <span className="muted">
            Page {p.page} of {pages}
          </span>
          {p.page < pages ? <Link href={issuesHref(p, { page: String(p.page + 1) })}>Next</Link> : <span />}
        </nav>
      ) : null}
    </section>
  );
}
