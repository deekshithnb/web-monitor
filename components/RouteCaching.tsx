import { CsvButton } from "@/components/CsvButton";
import { Rich } from "@/components/Rich";
import { formatBytes, formatCount, formatMs, formatPercent } from "@/lib/format";
import type { Insight, RouteCaching } from "@/lib/route-caching";

// Performance → Caching and page size: plain-English insights first, then
// one row per route and response type. Data from package 2.0+.

const SEVERITY_LABEL = { poor: "Poor", warn: "Needs work", info: "Tip" } as const;
const SEVERITY_BADGE = { poor: "poor", warn: "warn", info: "good" } as const;
const VARIANT_LABEL: Record<string, string> = { document: "Page", data: "Navigation data", api: "API" };

const bytes = (n: number | null) => (n === null ? "—" : formatBytes(Math.round(n)));
const ms = (n: number | null) => (n === null ? "—" : formatMs(Math.round(n)));

function policyText(r: RouteCaching["rows"][number]) {
  if (r.cdnShare >= 0.95) return `cached at CDN${r.swrShare >= 0.5 ? " · stale-while-revalidate" : ""}`;
  if (r.cdnShare >= 0.05) return `cached at CDN ${formatPercent(r.cdnShare)}`;
  return r.policy === "none" ? "no Cache-Control" : r.policy;
}

function InsightItem({ insight }: { insight: Insight }) {
  return (
    <li className="diag-issue">
      <div className="diag-head">
        <span className={`badge ${SEVERITY_BADGE[insight.severity]}`}>{SEVERITY_LABEL[insight.severity]}</span>
        <strong>{insight.title}</strong>
      </div>
      <p className="diag-meaning">
        <Rich text={insight.what} />
      </p>
      <div className="diag-why">
        <div className="stat-label">Why it matters</div>
        <p>
          <Rich text={insight.why} />
        </p>
      </div>
      <div className="diag-why">
        <div className="stat-label">Likely cause</div>
        <p>
          <Rich text={insight.cause} />
        </p>
      </div>
      <div className="diag-fix">
        <div className="stat-label">How to fix it</div>
        <p>
          <Rich text={insight.fix} />
        </p>
      </div>
    </li>
  );
}

export function RouteCachingSection({ data, title = "Caching and page size" }: { data: RouteCaching; title?: string }) {
  if (data.off) {
    return (
      <section className="card section">
        <h2>{title}</h2>
        <p className="empty">Turned off on this monitor (MONITOR_FEATURES_OFF includes routes).</p>
      </section>
    );
  }
  return (
    <section className="card section diagnosis" id="caching">
      <h2>
        {title} <span className="muted">how pages are sent and whether the CDN can keep them</span>
        {data.rows.length ? <CsvButton name="caching-and-size" /> : null}
      </h2>
      {!data.rows.length ? (
        <p className="empty">
          No response data in this time range. It comes from the site&apos;s server with package 2.0 or later (instrumentation.ts
          re-exporting register); no other change is needed. Check /api/web-monitor/status on the site: features.routes should be true.
        </p>
      ) : (
        <>
          {data.insights.length ? (
            <ol className="diag-list caching-insights">
              {data.insights.slice(0, 6).map((i) => (
                <InsightItem key={`${i.route}|${i.title}`} insight={i} />
              ))}
            </ol>
          ) : (
            <p className="muted">No caching or size problems found for routes with 20 or more requests.</p>
          )}
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th className="issue-col">Route</th>
                  <th className="hide-narrow">Type</th>
                  <th className="num">Requests</th>
                  <th title="What the Cache-Control header lets the CDN do">Caching</th>
                  <th className="num" title="Median and largest 5% of response size, as sent by the server">
                    Size
                  </th>
                  <th className="num" title="Time to first byte, for most requests (3 in 4)">
                    First byte
                  </th>
                  <th className="num hide-narrow" title="Requests that were the first on a newly started server instance">
                    Cold starts
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={`${r.variant}|${r.route}`}>
                    <td className="truncate" title={r.unnamed ? `${r.route}: a path; Next.js gave no route pattern` : r.route}>
                      {r.route}
                      {r.unnamed ? <span className="muted"> · path</span> : null}
                    </td>
                    <td className="hide-narrow muted">{VARIANT_LABEL[r.variant] ?? r.variant}</td>
                    <td className="num">{formatCount(r.requests)}</td>
                    <td>
                      <span className={`badge ${r.cdnShare >= 0.5 ? "good" : r.policy === "public" ? "warn" : "poor"}`}>{policyText(r)}</span>
                    </td>
                    <td className="num">
                      {bytes(r.bytesP50)}
                      {r.bytesP95 !== null ? <span className="muted"> · {bytes(r.bytesP95)}</span> : null}
                    </td>
                    <td className="num">{ms(r.ttfbP75)}</td>
                    <td className="num hide-narrow">{formatCount(r.coldStarts)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted section-note">Release filter does not apply here: these figures are kept per route and hour to stay small.</p>
        </>
      )}
    </section>
  );
}
