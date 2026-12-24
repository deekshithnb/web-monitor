import Link from "next/link";
import { AutoRefresh } from "@/components/AutoRefresh";
import { FilterBar } from "@/components/FilterBar";
import { LiveNow } from "@/components/LiveNow";
import { Time } from "@/components/TimeProvider";
import { Header, Stat, StorageError, Table } from "@/components/ui";
import { storageLimitBytes } from "@/lib/config";
import { NO_FILTER_OPTIONS } from "@/lib/db";
import { filterParams, parseFilters } from "@/lib/filters";
import { errorTitle, formatBytes, formatCount, formatMs, formatVital } from "@/lib/format";
import { healthScore, suggestions, VITAL_NAMES } from "@/lib/insights";
import { getLiveNow, type LiveNow as LiveData } from "@/lib/live";
import { getOverview, type Overview } from "@/lib/overview";

export const dynamic = "force-dynamic";

export default async function OverviewPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const filters = parseFilters(await searchParams);
  let overview: Overview | null = null;
  let live: LiveData | null = null;
  let loadError: string | null = null;
  try {
    // The live count is optional: the page still loads if it fails.
    [overview, live] = await Promise.all([getOverview(filters), getLiveNow(filters.env).catch(() => null)]);
  } catch (err) {
    console.error("Failed to load overview:", err);
    loadError = err instanceof Error ? err.message : String(err);
  }

  // Links to other pages keep the selected range and environment.
  const filterQuery = filterParams(filters);
  return (
    <div className="shell">
      <Header current="/" />
      <FilterBar filters={filters} options={overview?.filterOptions ?? NO_FILTER_OPTIONS}>
        <AutoRefresh />
      </FilterBar>
      {overview ? (
        <>
          <LiveNow initial={live} env={filters.env} />
          <OverviewBody o={overview} filterQuery={filterQuery} />
        </>
      ) : (
        <StorageError message={loadError} />
      )}
    </div>
  );
}

/** `path` with the current filters and any extra parameters. */
function withFilters(filterQuery: URLSearchParams, path: string, extra: Record<string, string> = {}) {
  const params = new URLSearchParams(filterQuery);
  for (const [k, v] of Object.entries(extra)) params.set(k, v);
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

function OverviewBody({ o, filterQuery }: { o: Overview; filterQuery: URLSearchParams }) {
  const score = healthScore(o);
  const scoreClass = score >= 85 ? "good" : score >= 60 ? "warn" : "poor";
  const tips = suggestions(o);

  return (
    <>
      <section className="grid" aria-label="Summary">
        <Stat label="Health score" value={<span className={`badge ${scoreClass}`}>{score} / 100</span>} />
        <Stat label="Page views" value={formatCount(o.pageViews)} />
        <Stat
          label="New issues"
          value={formatCount(o.newIssues)}
          sub={`${formatCount(o.openIssues)} open with recent events`}
          href={withFilters(filterQuery, "/issues")}
        />
        <Stat label="Browser errors" value={formatCount(o.errorsBySource.browser)} href={withFilters(filterQuery, "/issues", { source: "browser" })} />
        <Stat label="Server errors" value={formatCount(o.errorsBySource.server)} href={withFilters(filterQuery, "/issues", { source: "server" })} />
        <Stat
          label="Server requests"
          value={formatCount(o.requests.count)}
          sub={
            o.requests.count
              ? `p75 ${formatMs(o.requests.p75)} · ${formatCount(o.requests.failed)} failed`
              : "No traced requests"
          }
          href={withFilters(filterQuery, "/traces")}
        />
        <Stat label="Failed browser requests" value={formatCount(o.failedNetworkCount)} />
        <Stat label="Blocking time" value={formatMs(o.blockingMs)} sub={`${formatCount(o.longTasks)} long tasks`} />
      </section>

      <section className="grid" aria-label="Web vitals (p75)">
        {VITAL_NAMES.map((name) => {
          const v = o.vitals[name];
          return (
            <Stat
              key={name}
              label={`${name} · p75`}
              value={formatVital(name, v.p75)}
              sub={
                <>
                  <span className={`badge ${v.rating}`}>{v.rating === "warn" ? "needs work" : v.rating}</span>{" "}
                  {formatCount(v.samples)} samples
                </>
              }
              href={withFilters(filterQuery, "/performance", name === "LCP" ? {} : { vital: name })}
            />
          );
        })}
      </section>

      <section className="card" style={{ marginBottom: 16 }}>
        <h2>Suggestions</h2>
        {tips.length ? (
          <ul className="suggestions">
            {tips.map((t, i) => (
              <li key={i}>
                <strong>{t.area}:</strong> {t.title}
                <div className="muted">{t.fix}</div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="empty">Nothing to fix in this time range.</p>
        )}
      </section>

      <div className="two-col">
        <section className="card">
          <h2>
            Slowest upstream calls <Link href={withFilters(filterQuery, "/requests")} className="muted">all calls</Link>
          </h2>
          <Table
            empty="No upstream calls recorded."
            head={["Call", "Calls", "p75", "Failures"]}
            numeric={[1, 2, 3]}
            rows={o.upstream.map((u) => [
              <Link key="n" href={withFilters(filterQuery, "/requests/call", { name: u.name })} className="truncate" title={u.name}>
                {u.name}
              </Link>,
              formatCount(u.calls),
              formatMs(u.p75),
              u.failures ? <span key="f" className="badge poor">{u.failures}</span> : "0",
            ])}
          />
        </section>
        <section className="card">
          <h2>
            Top pages <Link href={withFilters(filterQuery, "/performance")} className="muted">all routes</Link>
          </h2>
          <Table
            empty="No page views recorded."
            head={["Route", "Views", "Errors"]}
            numeric={[1, 2]}
            rows={o.topPages.map((p) => [
              <Link key="r" href={withFilters(filterQuery, "/performance/route", { route: p.route })} className="truncate" title={p.route}>
                {p.route}
              </Link>,
              formatCount(p.hits),
              formatCount(p.errors),
            ])}
          />
        </section>
      </div>

      <section className="card" style={{ marginBottom: 16 }}>
        <h2>Recent errors</h2>
        {o.recentErrors.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Source</th>
                  <th>Route</th>
                  <th>Error</th>
                </tr>
              </thead>
              <tbody>
                {o.recentErrors.map((e, i) => (
                  <tr key={i}>
                    <td className="nowrap muted">{<Time at={e.ts} />}</td>
                    <td>{e.source}</td>
                    <td className="truncate" title={e.route}>{e.route ?? "—"}</td>
                    <td>
                      {e.issueId ? (
                        <Link href={withFilters(filterQuery, `/issues/${e.issueId}`)}>
                          {errorTitle(e.name, e.message)}
                        </Link>
                      ) : (
                        errorTitle(e.name, e.message)
                      )}
                      {e.kind ? <div className="muted">{e.kind}{e.release ? ` · release ${e.release}` : ""}</div> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="empty">No errors in this time range.</p>
        )}
      </section>

      <div className="two-col">
        <section className="card">
          <h2>Recent failed upstream calls</h2>
          <Table
            empty="No failed upstream calls."
            head={["Time", "Call", "Status", "Duration"]}
            numeric={[2, 3]}
            rows={o.recentFailedSpans.map((s) => [
              <span key="t" className="nowrap muted">{<Time at={s.ts} />}</span>,
              <span key="n" title={String(s.attrs?.message ?? "")}>{s.name}</span>,
              s.httpStatus ?? String(s.attrs?.reason ?? "failed"),
              formatMs(s.durationMs),
            ])}
          />
        </section>
        <section className="card">
          <h2>Recent failed browser requests</h2>
          <Table
            empty="No failed browser requests."
            head={["Time", "Target", "Status", "Duration"]}
            numeric={[2, 3]}
            rows={o.recentFailedNetwork.map((n) => [
              <span key="t" className="nowrap muted">{<Time at={n.ts} />}</span>,
              <span key="n" className="truncate" title={n.name}>{n.name ?? "—"}</span>,
              n.status ?? String(n.data?.error ?? "failed"),
              formatMs(n.durationMs ?? null),
            ])}
          />
        </section>
      </div>

      <StorageCard storage={o.storage} />
    </>
  );
}

function StorageCard({ storage }: { storage: Overview["storage"] }) {
  if (!storage) {
    return (
      <section className="card">
        <h2>Storage</h2>
        <p className="empty">Storage statistics are not available for this database user.</p>
      </section>
    );
  }
  // Shown against the plan's limit only when STORAGE_LIMIT_MB is set.
  const limit = storageLimitBytes();
  const share = limit ? Math.min(100, (storage.bytes / limit) * 100) : null;
  return (
    <section className="card">
      <h2>Storage</h2>
      {limit && share !== null ? (
        <div className="meter" role="img" aria-label={`${share.toFixed(1)}% of ${formatBytes(limit)}`}>
          <span style={{ width: `${share}%` }} />
        </div>
      ) : null}
      <p>
        {formatBytes(storage.bytes)} used
        {limit && share !== null ? ` (${share.toFixed(1)}% of ${formatBytes(limit)})` : ""}: data{" "}
        {formatBytes(storage.dataBytes)}, indexes {formatBytes(storage.indexBytes)}, {formatCount(storage.documents)}{" "}
        documents
        {storage.bytesPerDocument !== null ? `, about ${formatBytes(storage.bytesPerDocument)} per document` : ""}.
      </p>
      {storage.documents < 5000 ? (
        <p className="muted">
          With few documents, index overhead inflates the per-document size. Use it for the storage estimate once
          there are several thousand documents.
        </p>
      ) : null}
    </section>
  );
}
