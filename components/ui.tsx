import Link from "next/link";
import type { TimePrefs } from "@/lib/time";
import { getTimePrefs } from "@/lib/time-server";
import { NAV, type NavHref } from "./nav";
import { TimeSettings } from "./TimeSettings";

/** The page title; navigation lives in the sidebar (components/Sidebar.tsx). */
export function Header({ current, title }: { current: NavHref; title?: string }) {
  return (
    <header className="topbar">
      <h1>{title ?? NAV.find((item) => item.href === current)?.label}</h1>
      <TimeSettings />
    </header>
  );
}

/** The way back from a detail page to its list, as a quiet pill button above the content. */
export function BackLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link href={href} className="back-link">
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M19 12H5M11 6l-6 6 6 6" />
      </svg>
      {children}
    </Link>
  );
}

export function Stat({
  label,
  value,
  sub,
  href,
  title,
}: {
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  href?: string;
  /** Shown on hover, e.g. what the figure means. */
  title?: string;
}) {
  const body = (
    <>
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {sub ? <div className="stat-sub">{sub}</div> : null}
    </>
  );
  return href ? (
    <Link href={href} className="card card-link" title={title}>
      {body}
    </Link>
  ) : (
    <div className="card" title={title}>
      {body}
    </div>
  );
}

export function Table({
  head,
  rows,
  numeric = [],
  empty,
}: {
  head: string[];
  rows: React.ReactNode[][];
  numeric?: number[];
  empty: string;
}) {
  if (!rows.length) return <p className="empty">{empty}</p>;
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            {head.map((h, i) => (
              <th key={h} className={numeric.includes(i) ? "num" : undefined}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((cells, r) => (
            <tr key={r}>
              {cells.map((c, i) => (
                <td key={i} className={numeric.includes(i) ? "num" : undefined}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Bar chart of counts over time, drawn as SVG on the server in the viewer's time zone. */
export async function BarChart({
  buckets,
  label,
  formatBucket,
  formatValue = String,
}: {
  buckets: { start: Date; count: number }[];
  label: string;
  formatBucket: (d: Date, prefs: TimePrefs) => string;
  /** For charts of durations or other values rather than counts. */
  formatValue?: (n: number) => string;
}) {
  const { prefs } = await getTimePrefs();
  const bucketLabel = (d: Date) => formatBucket(d, prefs);
  const max = Math.max(1, ...buckets.map((b) => b.count));
  const width = 100 / Math.max(1, buckets.length);
  const total = buckets.reduce((sum, b) => sum + b.count, 0);
  return (
    <figure className="chart">
      <svg viewBox="0 0 100 40" preserveAspectRatio="none" role="img" aria-label={formatValue === String ? `${label}: ${total} in total` : label}>
        {buckets.map((b, i) => {
          const h = (b.count / max) * 38;
          return (
            <rect key={i} x={i * width + width * 0.1} y={40 - h} width={width * 0.8} height={h} className="bar">
              <title>{`${bucketLabel(b.start)}: ${formatValue(b.count)}`}</title>
            </rect>
          );
        })}
      </svg>
      <figcaption className="chart-axis">
        <span>{buckets[0] ? bucketLabel(buckets[0].start) : ""}</span>
        <span>max {formatValue(max)}</span>
        <span>{buckets.at(-1) ? bucketLabel(buckets.at(-1)!.start) : ""}</span>
      </figcaption>
    </figure>
  );
}

export function FactCard({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="card">
      <div className="stat-label">{label}</div>
      <div className="fact-value">{value}</div>
    </div>
  );
}

export function Breakdown({ title, rows, total }: { title: string; rows: { value: string; n: number }[]; total: number }) {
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

export function StorageError({ message }: { message: string | null }) {
  return (
    <div className="card notice">
      <h2>Storage unavailable</h2>
      <p>The dashboard could not read MongoDB. Check MONGODB_URI and the Atlas network access list.</p>
      <p className="muted">{message}</p>
    </div>
  );
}
