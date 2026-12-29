import Link from "next/link";
import { formatAgo, formatCount, formatPercent, formatVital } from "@/lib/format";
import type { CheckItem, Home } from "@/lib/home";
import { NO_DATA, trend } from "@/lib/home";
import type { Overview } from "@/lib/overview";
import { rate } from "@/lib/overview";

// The top of the Overview: status line, key numbers, "Needs attention" and
// the data-flow check. `link` adds the page's filters to a path.

type LinkFor = (path: string) => string;

const RATING_LABEL = { good: "good", warn: "needs work", poor: "poor", "no-data": "no data" } as const;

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

export function StatusCard({ home }: { home: Home }) {
  const { health, status, received, quiet } = home;
  // Without data there is nothing to score.
  const scored = status.headline !== NO_DATA;
  const scoreRating = !scored ? "" : health.score >= 85 ? "good" : health.score >= 60 ? "warn" : "poor";
  return (
    <section className="card home-status" aria-label="Status">
      <div className="home-score" title="Health score out of 100">
        <span className={`home-score-value ${scoreRating}`}>{scored ? health.score : "—"}</span>
        <span className="muted">health / 100</span>
      </div>
      <div className="home-verdict">
        <div>
          <strong>{status.headline}</strong>
          {status.details.length ? <span className="muted"> · {status.details.join(" · ")}</span> : null}
        </div>
        {health.deductions.length ? (
          <div className="home-deductions" aria-label="What lowered the score">
            {health.deductions.map((d) => (
              <span key={d.label} className={`badge ${d.rating}`}>
                −{d.points} {d.label}
              </span>
            ))}
          </div>
        ) : null}
      </div>
      <div className={`home-received ${quiet ? "warn" : "good"}`}>
        {received ? `Data received ${formatAgo(received)}` : "No data received yet"}
      </div>
    </section>
  );
}

function Sparkline({ values, tone }: { values: number[]; tone: string }) {
  if (values.length < 2 || !values.some((v) => v)) return null;
  const max = Math.max(...values);
  const points = values.map((v, i) => `${(i / (values.length - 1)) * 100},${18 - (v / max) * 16}`).join(" ");
  return (
    <svg className={`home-spark tone-${tone}`} viewBox="0 0 100 20" preserveAspectRatio="none" aria-hidden="true">
      <polyline points={points} />
    </svg>
  );
}

function Trend({ t }: { t: ReturnType<typeof trend> }) {
  if (!t) return <div className="home-trend muted">no earlier data</div>;
  const arrow = "up" in t ? (t.up ? "▲" : "▼") : "";
  return (
    <div className={`home-trend ${t.tone}`}>
      {arrow} {t.text} <span className="muted">vs previous</span>
    </div>
  );
}

export function KeyNumbers({ home, o, link }: { home: Home; o: Overview; link: LinkFor }) {
  const { current: c, previous: p, spark } = home;
  const perHundred = (errors: number, views: number) => (views ? (errors / views) * 100 : null);
  const failedShare = (failed: number, calls: number) => (calls ? failed / calls : null);
  const errorRate = perHundred(c.browserErrors, c.pageViews);
  const failRate = failedShare(c.failedNetwork, c.networkCalls);
  const lcpRating = rate("LCP", c.lcp);
  const ttfbRating = rate("TTFB", c.ttfb);
  return (
    <>
      <section className="grid home-numbers" aria-label="Key numbers">
        <Link href={link("/traffic")} className="card card-link">
          <div className="stat-label">Page views</div>
          <div className="stat-value">{formatCount(c.pageViews)}</div>
          <Trend t={trend(c.pageViews, p.pageViews, "count", null)} />
          <Sparkline values={spark.views} tone="1" />
        </Link>
        <Link href={link("/issues?source=browser")} className="card card-link" title="Browser errors for every 100 page views">
          <div className="stat-label">Errors per 100 page views</div>
          <div className="stat-value">{errorRate === null ? "—" : errorRate.toFixed(errorRate < 10 ? 1 : 0)}</div>
          <Trend t={trend(errorRate, perHundred(p.browserErrors, p.pageViews), "count", true)} />
          <Sparkline values={spark.errors} tone="8" />
        </Link>
        <Link href={link("/performance")} className="card card-link" title="Largest Contentful Paint, for most visits (3 in 4)">
          <div className="stat-label">Main content load</div>
          <div className="stat-value">{formatVital("LCP", c.lcp)}</div>
          <span className={`badge ${lcpRating}`}>{RATING_LABEL[lcpRating]}</span>
          <Trend t={trend(c.lcp, p.lcp, "ms", true)} />
        </Link>
        <Link href={link("/performance?vital=TTFB")} className="card card-link" title="Time to First Byte, for most visits (3 in 4)">
          <div className="stat-label">Server response</div>
          <div className="stat-value">{formatVital("TTFB", c.ttfb)}</div>
          <span className={`badge ${ttfbRating}`}>{RATING_LABEL[ttfbRating]}</span>
          <Trend t={trend(c.ttfb, p.ttfb, "ms", true)} />
        </Link>
        <div className="card" title="Browser fetch and XHR calls that failed or returned an error status">
          <div className="stat-label">Failed requests</div>
          <div className="stat-value">{failRate === null ? "—" : formatPercent(failRate)}</div>
          <div className="home-trend muted">
            {formatCount(c.failedNetwork)} of {formatCount(c.networkCalls)} calls
          </div>
          <Trend t={trend(failRate, failedShare(p.failedNetwork, p.networkCalls), "rate", true)} />
          <Sparkline values={spark.failed} tone="4" />
        </div>
      </section>
      <details className="home-more">
        <summary>More numbers</summary>
        <div className="grid">
          <Link href={link("/issues")} className="card card-link">
            <div className="stat-label">New issues</div>
            <div className="stat-value">{formatCount(o.newIssues)}</div>
            <div className="stat-sub">{formatCount(o.openIssues)} open with recent events</div>
          </Link>
          <Link href={link("/issues?source=server")} className="card card-link">
            <div className="stat-label">Server errors</div>
            <div className="stat-value">{formatCount(o.errorsBySource.server)}</div>
          </Link>
          <Link href={link("/traces")} className="card card-link">
            <div className="stat-label">Server requests</div>
            <div className="stat-value">{formatCount(o.requests.count)}</div>
            <div className="stat-sub">
              {o.requests.count ? `${formatCount(o.requests.failed)} failed` : "No traced requests"}
            </div>
          </Link>
          <div className="card" title="JavaScript time over 50 ms per long task, averaged over page views">
            <div className="stat-label">Blocking time per page view</div>
            <div className="stat-value">{o.pageViews ? formatVital("INP", Math.round(o.blockingMs / o.pageViews)) : "—"}</div>
            <div className="stat-sub">{formatCount(o.longTasks)} long tasks</div>
          </div>
        </div>
      </details>
    </>
  );
}

export function NeedsAttention({ home, link }: { home: Home; link: LinkFor }) {
  return (
    <section className="card section home-attention">
      <h2>Needs attention</h2>
      {home.attention.length ? (
        <ol>
          {home.attention.map((item, i) => (
            <li key={`${item.title}|${i}`}>
              <span className={`badge ${item.rating} home-rank`}>{i + 1}</span>
              <div className="home-attention-text">
                <strong className="truncate" title={item.title}>
                  {item.title}
                </strong>
                <span className="muted">{item.detail}</span>
              </div>
              <Link href={link(item.href)} className="nowrap">
                {item.action} →
              </Link>
            </li>
          ))}
        </ol>
      ) : (
        <p className="empty">Nothing needs attention in this time range.</p>
      )}
    </section>
  );
}

const CHECK_ICON: Record<CheckItem["state"], string> = { ok: "✓", fail: "✗", unknown: "?" };

export function DataFlowCheck({ home }: { home: Home }) {
  if (!home.quiet) return null;
  return (
    <section className="card section home-flow" role="status">
      <h2>{home.received ? `No data in the last 30 minutes` : "No data received yet"}</h2>
      <p className="muted">
        {home.received ? `Last data arrived ${formatAgo(home.received)}. ` : ""}Check these, in order:
      </p>
      <ul>
        {home.checks.map((c) => (
          <li key={c.text} className={`home-check ${c.state}`}>
            <span className="home-check-icon" aria-label={c.state === "ok" ? "OK" : c.state === "fail" ? "Problem" : "Check"}>
              {CHECK_ICON[c.state]}
            </span>
            <span>
              <Rich text={c.text} />
              {c.detail ? <span className="muted"> · {c.detail}</span> : null}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
