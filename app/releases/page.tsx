import Link from "next/link";
import { AutoRefresh } from "@/components/AutoRefresh";
import { Time } from "@/components/TimeProvider";
import { Header, StorageError } from "@/components/ui";
import { listFilterOptions, NO_FILTER_OPTIONS, type FilterOptions } from "@/lib/db";
import { liveAt } from "@/lib/deploys";
import { firstParam } from "@/lib/filters";
import { Delta } from "@/components/ReleaseDelta";
import { formatCount } from "@/lib/format";
import { releaseHealth, releaseHref, VERDICTS, type ReleaseRow } from "@/lib/releases";

export const dynamic = "force-dynamic";
export const metadata = { title: "Releases" };

export default async function ReleasesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const env = firstParam((await searchParams).env) || "all";
  let rows: ReleaseRow[] | null = null;
  let options: FilterOptions = NO_FILTER_OPTIONS;
  let loadError: string | null = null;
  try {
    [rows, options] = await Promise.all([releaseHealth(env), listFilterOptions()]);
  } catch (err) {
    console.error("Failed to load releases:", err);
    loadError = err instanceof Error ? err.message : String(err);
  }

  return (
    <div className="shell">
      <Header current="/releases" />
      <form method="get" className="filters card">
        <label>
          <span className="muted">Environment</span>
          <select name="env" defaultValue={env}>
            <option value="all">All</option>
            {(options.envs.includes(env) || env === "all" ? options.envs : [...options.envs, env]).map((e) => (
              <option key={e} value={e}>
                {e}
              </option>
            ))}
          </select>
        </label>
        <AutoRefresh />
        <button type="submit">Apply</button>
      </form>
      <p className="muted">
        Each release compared with the one before it in the same app and environment. A release appears when its first
        data arrives or when a pipeline reports it (<code>scripts/mark-deploy.mjs</code>).
      </p>
      {rows ? <ReleaseTable rows={rows} /> : <StorageError message={loadError} />}
    </div>
  );
}

function ReleaseTable({ rows }: { rows: ReleaseRow[] }) {
  if (!rows.length) {
    return (
      <section className="card section">
        <p className="empty">
          No releases yet. Set a release on the site (<code>WEB_MONITOR_RELEASE</code> or <code>data-release</code>), or
          report deploys from your pipeline.
        </p>
      </section>
    );
  }
  return (
    <section className="card section">
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th className="issue-col">Release</th>
              <th>Health</th>
              <th className="num">Error rate</th>
              <th className="num hide-narrow">Page views</th>
              <th className="num hide-narrow">New issues</th>
              <th className="num hide-narrow">LCP p75</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ deploy, previous, stats, previousStats, comparison }) => {
              const at = liveAt(deploy);
              return (
                <tr key={`${deploy.app}|${deploy.env}|${deploy.release}`}>
                  <td>
                    <Link href={releaseHref(deploy)} className="issue-title">
                      {deploy.release}
                    </Link>
                    <div className="muted issue-meta">
                      <span>{deploy.app}</span>
                      <span>{deploy.env}</span>
                      {at ? <span>live {<Time at={at} />}</span> : null}
                      {deploy.commit ? <span>{deploy.commit.slice(0, 8)}</span> : null}
                      {deploy.deployedBy ? <span>by {deploy.deployedBy}</span> : null}
                      {previous ? <span>after {previous.release}</span> : <span>first release seen</span>}
                    </div>
                  </td>
                  <td>
                    <span className={`badge ${VERDICTS[comparison.verdict].className}`} title={comparison.reasons.join("; ") || undefined}>
                      {VERDICTS[comparison.verdict].label}
                    </span>
                  </td>
                  <td className="num">
                    <Delta now={comparison.rate} before={comparison.previousRate} unit={comparison.basis === "pageviews" ? "per100" : "rate"} />
                    <div className="muted issue-meta">
                      {comparison.basis === "requests" ? "of requests" : comparison.basis === "pageviews" ? "per 100 page views" : ""}
                    </div>
                  </td>
                  <td className="num hide-narrow">{formatCount(stats.pageViews)}</td>
                  <td className="num hide-narrow">{stats.newIssues ? <span className="badge poor">{stats.newIssues}</span> : "0"}</td>
                  <td className="num hide-narrow">
                    <Delta now={stats.lcp} before={previousStats?.lcp ?? null} unit="ms" />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
