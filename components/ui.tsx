import Link from "next/link";
import { authMode } from "@/lib/auth";
import { logout } from "@/app/login/actions";

const NAV = [
  { href: "/", label: "Overview" },
  { href: "/issues", label: "Issues" },
  { href: "/traces", label: "Traces" },
] as const;

export function Header({ current, title }: { current: (typeof NAV)[number]["href"]; title?: string }) {
  return (
    <header className="topbar">
      <div className="brand">
        <h1>{title ?? "Web Monitor"}</h1>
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
}: {
  buckets: { start: Date; count: number }[];
  label: string;
  formatBucket: (d: Date) => string;
}) {
  const max = Math.max(1, ...buckets.map((b) => b.count));
  const width = 100 / Math.max(1, buckets.length);
  const total = buckets.reduce((sum, b) => sum + b.count, 0);
  return (
    <figure className="chart">
      <svg viewBox="0 0 100 40" preserveAspectRatio="none" role="img" aria-label={`${label}: ${total} in total`}>
        {buckets.map((b, i) => {
          const h = (b.count / max) * 38;
          return (
            <rect key={i} x={i * width + width * 0.1} y={40 - h} width={width * 0.8} height={h} className="bar">
              <title>{`${formatBucket(b.start)}: ${b.count}`}</title>
            </rect>
          );
        })}
      </svg>
      <figcaption className="chart-axis">
        <span>{buckets[0] ? formatBucket(buckets[0].start) : ""}</span>
        <span>max {max}</span>
        <span>{buckets.at(-1) ? formatBucket(buckets.at(-1)!.start) : ""}</span>
      </figcaption>
    </figure>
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
