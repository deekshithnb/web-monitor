import Link from "next/link";
import { authMode } from "@/lib/auth";
import { monitorName } from "@/lib/config";
import { logout } from "@/app/login/actions";

const NAV = [
  { href: "/", label: "Overview" },
  { href: "/issues", label: "Issues" },
  { href: "/sessions", label: "Sessions" },
  { href: "/traces", label: "Traces" },
  { href: "/logs", label: "Logs" },
  { href: "/performance", label: "Performance" },
  { href: "/requests", label: "Requests" },
  { href: "/alerts", label: "Alerts" },
] as const;

export function Header({ current, title }: { current: (typeof NAV)[number]["href"]; title?: string }) {
  return (
    <header className="topbar">
      <div className="brand">
        <h1>{title ?? monitorName()}</h1>
        <nav aria-label="Pages">
          {NAV.map((item) => (
            <Link key={item.href} href={item.href} aria-current={item.href === current ? "page" : undefined}>
              {item.label}
            </Link>
          ))}
        </nav>
      </div>
      {authMode() === "password" ? (
        <form action={logout}>
          <button className="link-button">Sign out</button>
        </form>
      ) : null}
    </header>
  );
}

export function Stat({
  label,
  value,
  sub,
  href,
}: {
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  href?: string;
}) {
  const body = (
    <>
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {sub ? <div className="stat-sub">{sub}</div> : null}
    </>
  );
  return href ? (
    <Link href={href} className="card card-link">
      {body}
    </Link>
  ) : (
    <div className="card">{body}</div>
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

/** Bar chart of counts over time, drawn as SVG on the server. */
export function BarChart({
  buckets,
  label,
  formatBucket,
  formatValue = String,
}: {
  buckets: { start: Date; count: number }[];
  label: string;
  formatBucket: (d: Date) => string;
  /** For charts of durations or other values rather than counts. */
  formatValue?: (n: number) => string;
}) {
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
              <title>{`${formatBucket(b.start)}: ${formatValue(b.count)}`}</title>
            </rect>
          );
        })}
      </svg>
      <figcaption className="chart-axis">
        <span>{buckets[0] ? formatBucket(buckets[0].start) : ""}</span>
        <span>max {formatValue(max)}</span>
        <span>{buckets.at(-1) ? formatBucket(buckets.at(-1)!.start) : ""}</span>
      </figcaption>
    </figure>
  );
}

export function FactCard({ label, value }: { label: string; value: string }) {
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
