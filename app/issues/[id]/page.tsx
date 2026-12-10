import Link from "next/link";
import { notFound } from "next/navigation";
import { BarChart, Header, StorageError } from "@/components/ui";
import { parseFilters, RANGES, type Filters } from "@/lib/filters";
import { errorTitle, formatCount, formatTime } from "@/lib/format";
import { getIssue, parseIssueId } from "@/lib/issues";
import type { ErrorDoc, IssueStatus } from "@/lib/types";
import { changeIssueStatus } from "../actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Issue · Web Monitor" };

type Detail = NonNullable<Awaited<ReturnType<typeof getIssue>>>;

const ACTIONS: Record<IssueStatus, { status: IssueStatus; label: string }[]> = {
  open: [
    { status: "resolved", label: "Resolve" },
    { status: "ignored", label: "Ignore" },
  ],
  resolved: [{ status: "open", label: "Reopen" }],
  ignored: [{ status: "open", label: "Stop ignoring" }],
};

const formatBucket = (range: Filters["range"]) => (d: Date) =>
  range === "14d" ? d.toISOString().slice(0, 10) : d.toISOString().slice(5, 16).replace("T", " ");

export default async function IssuePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const id = parseIssueId((await params).id);
  if (!id) notFound();
  // The issue fixes the environment; only the time range applies here.
  const filters = parseFilters({ ...(await searchParams), env: "all" });

  let detail: Detail | null = null;
  let loadError: string | null = null;
  try {
    detail = await getIssue(id, filters);
  } catch (err) {
    console.error("Failed to load issue:", err);
    loadError = err instanceof Error ? err.message : String(err);
  }
  if (!detail && !loadError) notFound();

  return (
    <div className="shell">
      <Header current="/issues" />
      <p>
        <Link href={`/issues?range=${filters.range}`}>← All issues</Link>
      </p>
      {detail ? <IssueDetail d={detail} filters={filters} /> : <StorageError message={loadError} />}
    </div>
  );
}

function IssueDetail({ d, filters }: { d: Detail; filters: Filters }) {
  const { issue } = d;
  return (
    <>
      <section className="card issue-head">
        <div className="issue-head-main">
          <h2 className="issue-heading">{issue.title}</h2>
          <div className="muted issue-meta">
            <span className={`badge status-${issue.status}`}>{issue.status}</span>
            <span className="badge no-data">{issue.source}</span>
            <span>{issue.app}</span>
            <span>{issue.env}</span>
            {issue.lastRoute ? <span>{issue.lastRoute}</span> : null}
          </div>
        </div>
        <div className="actions">
          {ACTIONS[issue.status].map((a) => (
            <form key={a.status} action={changeIssueStatus}>
              <input type="hidden" name="id" value={issue.id} />
              <input type="hidden" name="status" value={a.status} />
              <button type="submit" className={a.status === "open" ? undefined : "secondary"}>
                {a.label}
              </button>
            </form>
          ))}
        </div>
      </section>

      <section className="grid" aria-label="Summary">
        <Fact label="Events in range" value={formatCount(d.inRange)} />
        <Fact label="Events all time" value={formatCount(issue.count)} />
        <Fact label="First seen" value={formatTime(issue.firstSeen)} />
        <Fact label="Last seen" value={formatTime(issue.lastSeen)} />
        <Fact label="Last release" value={issue.lastRelease ?? "—"} />
      </section>

      <section className="card section">
        <div className="section-head">
          <h2>Occurrences</h2>
          <form method="get" className="filters">
            <select name="range" defaultValue={filters.range} aria-label="Time range">
              {Object.entries(RANGES).map(([key, r]) => (
                <option key={key} value={key}>
                  {r.label}
                </option>
              ))}
            </select>
            <button type="submit">Apply</button>
          </form>
        </div>
        <BarChart buckets={d.chart} label="Occurrences over time" formatBucket={formatBucket(filters.range)} />
      </section>

      <section className="grid breakdowns" aria-label="Affected">
        <Breakdown title="Routes" rows={d.routes} total={d.inRange} />
        {issue.source === "browser" ? (
          <>
            <Breakdown title="Browsers" rows={d.browsers} total={d.inRange} />
            <Breakdown title="Operating systems" rows={d.os} total={d.inRange} />
          </>
        ) : null}
        <Breakdown title="Releases" rows={d.releases} total={d.inRange} />
      </section>

      <section className="card section">
        <h2>Recent occurrences</h2>
        {d.recent.length ? (
          d.recent.map((e, i) => <Occurrence key={i} e={e} open={i === 0} />)
        ) : (
          <p className="empty">No occurrences in this time range. Older ones are deleted after the retention period.</p>
        )}
      </section>
    </>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="card">
      <div className="stat-label">{label}</div>
      <div className="fact-value">{value}</div>
    </div>
  );
}

function Breakdown({ title, rows, total }: { title: string; rows: { value: string; n: number }[]; total: number }) {
  return (
    <div className="card">
      <h2>{title}</h2>
      {rows.length ? (
        <ul className="breakdown">
          {rows.map((r) => {
            const share = total ? (r.n / total) * 100 : 0;
            return (
              <li key={r.value}>
                <div className="breakdown-row">
                  <span className="truncate" title={r.value}>
                    {r.value}
                  </span>
                  <span className="num muted">{Math.round(share)}%</span>
                </div>
                <div className="meter">
                  <span style={{ width: `${share}%` }} />
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="empty">No data.</p>
      )}
    </div>
  );
}

const DETAIL_FIELDS = ["digest", "method", "routeType", "renderSource", "filename", "line"] as const;

function Occurrence({ e, open }: { e: ErrorDoc; open: boolean }) {
  const breadcrumbs = Array.isArray(e.data?.breadcrumbs) ? (e.data.breadcrumbs as unknown[]).map(String) : [];
  const details = DETAIL_FIELDS.filter((k) => e.data?.[k] !== undefined && e.data?.[k] !== null).map(
    (k) => [k, String(e.data?.[k])] as const,
  );
  const context = [e.route, e.browser, e.os, e.release ? `release ${e.release}` : undefined, e.kind].filter(Boolean);

  return (
    <details className="occurrence" open={open}>
      <summary>
        <span className="nowrap muted">{formatTime(e.ts)}</span> <span>{context.join(" · ")}</span>
      </summary>
      <div className="occurrence-body">
        <p>
          <strong>{errorTitle(e.name, e.message)}</strong>
        </p>
        {e.stack ? <pre>{e.stack}</pre> : <p className="muted">No stack trace was sent with this error.</p>}
        {details.length ? (
          <dl className="kv">
            {details.map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        ) : null}
        {e.traceId ? (
          <p>
            <Link href={`/traces/${e.traceId}`}>Open the request trace</Link>
          </p>
        ) : null}
        {breadcrumbs.length ? (
          <>
            <h3>Breadcrumbs</h3>
            <pre>{breadcrumbs.join("\n")}</pre>
          </>
        ) : null}
      </div>
    </details>
  );
}
