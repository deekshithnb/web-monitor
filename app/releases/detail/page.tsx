import Link from "next/link";
import { notFound } from "next/navigation";
import { Delta } from "@/components/ReleaseDelta";
import { Time } from "@/components/TimeProvider";
import { FactCard, Header, StorageError, Table } from "@/components/ui";
import { liveAt } from "@/lib/deploys";
import { firstParam } from "@/lib/filters";
import { formatCount } from "@/lib/format";
import { percent, releaseDetail, releaseHref, VERDICTS } from "@/lib/releases";

export const dynamic = "force-dynamic";
export const metadata = { title: "Release" };

type Detail = NonNullable<Awaited<ReturnType<typeof releaseDetail>>>;

export default async function ReleaseDetailPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const app = firstParam(sp.app)?.slice(0, 100);
  const env = firstParam(sp.env)?.slice(0, 50);
  const release = firstParam(sp.release)?.slice(0, 100);
  if (!app || !env || !release) notFound();

  let detail: Detail | null = null;
  let loadError: string | null = null;
  try {
    detail = await releaseDetail({ app, env, release });
  } catch (err) {
    console.error("Failed to load release:", err);
    loadError = err instanceof Error ? err.message : String(err);
  }
  if (!detail && !loadError) notFound();

  return (
    <div className="shell">
      <Header current="/releases" />
      <p>
        <Link href={`/releases${env ? `?env=${encodeURIComponent(env)}` : ""}`}>← All releases</Link>
      </p>
      {detail ? <ReleaseView d={detail} /> : <StorageError message={loadError} />}
    </div>
  );
}

function ReleaseView({ d }: { d: Detail }) {
  const { deploy, previous, stats, previousStats, comparison } = d;
  const at = liveAt(deploy);
  const issuesHref = `/issues?range=14d&env=${encodeURIComponent(deploy.env)}&release=${encodeURIComponent(deploy.release)}`;
  return (
    <>
      <section className="card issue-head">
        <div className="issue-head-main">
          <h2 className="issue-heading">
            {deploy.release} <span className={`badge ${VERDICTS[comparison.verdict].className}`}>{VERDICTS[comparison.verdict].label}</span>
          </h2>
          <div className="muted issue-meta">
            <span>{deploy.app}</span>
            <span>{deploy.env}</span>
            {deploy.branch ? <span>branch {deploy.branch}</span> : null}
            {deploy.commit ? <span>commit {deploy.commit.slice(0, 12)}</span> : null}
            {deploy.deployedBy ? <span>by {deploy.deployedBy}</span> : null}
            {deploy.provider ? <span>{deploy.provider}</span> : null}
            {deploy.url ? (
              <a href={deploy.url} target="_blank" rel="noreferrer">
                Open the deploy
              </a>
            ) : null}
          </div>
          {comparison.reasons.length ? (
            <ul className="release-reasons">
              {comparison.reasons.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          ) : null}
          {deploy.notes ? <p className="muted">{deploy.notes}</p> : null}
        </div>
      </section>

      <section className="grid" aria-label="Deploy">
        <FactCard label="Live (first data)" value={deploy.firstSeenAt ? <Time at={deploy.firstSeenAt} /> : "No data yet"} />
        <FactCard label="Reported by pipeline" value={deploy.reportedAt ? <Time at={deploy.reportedAt} /> : "Not reported"} />
        <FactCard label="Previous release" value={previous ? previous.release : "None (first seen)"} />
        <FactCard label="Page views" value={formatCount(stats.pageViews)} />
      </section>

      <section className="card section">
        <h2>
          Compared with {previous ? previous.release : "the previous release"}{" "}
          <span className="muted">all retained data of each release; ▲ means higher than before</span>
        </h2>
        <Table
          head={["", "This release", "Previous"]}
          numeric={[1, 2]}
          empty=""
          rows={[
            ["Browser errors per 100 page views", <Delta key="p" now={stats.pageViews ? (stats.errors - stats.serverErrors) / stats.pageViews : null} before={previousStats?.pageViews ? (previousStats.errors - previousStats.serverErrors) / previousStats.pageViews : null} unit="per100" />, previousStats?.pageViews ? (((previousStats.errors - previousStats.serverErrors) / previousStats.pageViews) * 100).toFixed(1) : "—"],
            ["Server requests with an error", <Delta key="b" now={stats.requests ? stats.serverErrors / stats.requests : null} before={previousStats?.requests ? previousStats.serverErrors / previousStats.requests : null} unit="rate" />, previousStats?.requests ? percent(previousStats.serverErrors / previousStats.requests) : "—"],
            ["Errors", formatCount(stats.errors), previousStats ? formatCount(previousStats.errors) : "—"],
            ["New issues", formatCount(stats.newIssues), previousStats ? formatCount(previousStats.newIssues) : "—"],
            ["Page views", formatCount(stats.pageViews), previousStats ? formatCount(previousStats.pageViews) : "—"],
            ["Server requests", formatCount(stats.requests), previousStats ? formatCount(previousStats.requests) : "—"],
            ["LCP p75", <Delta key="c" now={stats.lcp} before={previousStats?.lcp ?? null} unit="ms" />, previousStats?.lcp ? <Delta key="d" now={previousStats.lcp} before={null} unit="ms" /> : "—"],
            ["INP p75", <Delta key="e" now={stats.inp} before={previousStats?.inp ?? null} unit="ms" />, previousStats?.inp ? <Delta key="f" now={previousStats.inp} before={null} unit="ms" /> : "—"],
            ["CLS p75", <Delta key="g" now={stats.cls} before={previousStats?.cls ?? null} unit="cls" />, previousStats?.cls !== null && previousStats?.cls !== undefined ? previousStats.cls.toFixed(3) : "—"],
          ]}
        />
        {previous ? (
          <p className="muted">
            <Link href={releaseHref(previous)}>Open {previous.release}</Link>
          </p>
        ) : null}
      </section>

      <section className="card section">
        <h2>
          New issues <span className="muted">first seen in this release</span>
        </h2>
        <Table
          head={["Issue", "Events", "Status"]}
          numeric={[1]}
          empty="No new issues in this release."
          rows={d.newIssues.map((i) => [
            <Link key="t" href={`/issues/${i.id}`} className="issue-title">
              {i.title}
            </Link>,
            formatCount(i.count),
            <span key="s" className={`badge status-${i.status}`}>
              {i.status}
            </span>,
          ])}
        />
      </section>

      {previous ? (
        <section className="card section">
          <h2>
            Issues that got worse <span className="muted">errors per 1,000 {d.unit}, at least twice the previous rate</span>
          </h2>
          <Table
            head={["Issue", "Now", "Before", "Events"]}
            numeric={[1, 2, 3]}
            empty="No existing issue got worse."
            rows={d.regressed.map((r) => [
              r.id ? (
                <Link key="t" href={`/issues/${r.id}`} className="issue-title">
                  {r.title}
                </Link>
              ) : (
                r.title
              ),
              r.now.toFixed(1),
              r.before.toFixed(1),
              formatCount(r.count),
            ])}
          />
        </section>
      ) : null}

      <p>
        <Link href={issuesHref}>All issues in {deploy.release}</Link>
        {at ? <span className="muted"> · went live {<Time at={at} />}</span> : null}
      </p>
    </>
  );
}
