import Link from "next/link";
import { THRESHOLDS, type VitalName } from "@/lib/insights";
import { rate } from "@/lib/overview";
import { formatValue, type Unit } from "./units";

// Grafana-style panels for the Metrics page, drawn on the server: a panel
// frame, gauges, stats with a sparkline, and bar gauges.

export function Panel({
  title,
  info,
  span = 12,
  actions,
  children,
}: {
  title: string;
  info?: string;
  /** Columns out of 12 on wide screens; narrow screens use the full width. */
  span?: 3 | 4 | 6 | 8 | 12;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className={`panel span-${span}`}>
      <header className="panel-head">
        <h2 title={info}>{title}</h2>
        {actions ? <div className="panel-actions">{actions}</div> : null}
      </header>
      {children}
    </section>
  );
}

const ARC_START = 150;
const ARC_SWEEP = 240;

function arc(cx: number, cy: number, r: number, from: number, to: number) {
  const pt = (f: number) => {
    const a = ((ARC_START + ARC_SWEEP * f) * Math.PI) / 180;
    return `${(cx + r * Math.cos(a)).toFixed(2)},${(cy + r * Math.sin(a)).toFixed(2)}`;
  };
  return `M${pt(from)}A${r},${r} 0 ${ARC_SWEEP * (to - from) > 180 ? 1 : 0} 1 ${pt(to)}`;
}

/**
 * A vital's p75 as a gauge: the outer ring shows the good / needs
 * improvement / poor bands, the inner arc the value in the band's color.
 */
export function VitalGauge({ name, p75, samples, href }: { name: VitalName; p75: number | null; samples: number; href: string }) {
  const [good, poor] = THRESHOLDS[name];
  const max = poor * 1.5;
  const f = (v: number) => Math.min(1, Math.max(0, v / max));
  const rating = rate(name, p75);
  const unit: Unit = name === "CLS" ? "cls" : "ms";
  const label = { good: "Good", warn: "Needs improvement", poor: "Poor", "no-data": "No data" }[rating];
  return (
    <Link href={href} className="gauge" aria-label={`${name} p75 ${formatValue(unit, p75)}, ${label}`}>
      <svg viewBox="0 0 120 92" aria-hidden="true">
        <path className="gauge-band tone-good" d={arc(60, 56, 50, 0, f(good) - 0.006)} />
        <path className="gauge-band tone-warn" d={arc(60, 56, 50, f(good) + 0.006, f(poor) - 0.006)} />
        <path className="gauge-band tone-poor" d={arc(60, 56, 50, f(poor) + 0.006, 1)} />
        <path className="gauge-track" d={arc(60, 56, 42, 0, 1)} />
        {p75 !== null ? <path className={`gauge-value tone-${rating}`} d={arc(60, 56, 42, 0, Math.max(0.01, f(p75)))} /> : null}
        <text className="gauge-number" x="60" y="62" textAnchor="middle">
          {formatValue(unit, p75)}
        </text>
      </svg>
      <div className="gauge-name">
        {name} <span className={`badge ${rating === "no-data" ? "" : rating}`}>{label}</span>
      </div>
      <div className="muted gauge-sub">p75 · {samples.toLocaleString("en-US")} samples</div>
    </Link>
  );
}

/** A headline number with the series behind it as a sparkline. */
export function StatPanel({
  title,
  value,
  sub,
  values,
  tone = "1",
  href,
}: {
  title: string;
  value: string;
  sub?: string;
  values: (number | null)[];
  tone?: string;
  href?: string;
}) {
  const max = Math.max(1, ...values.map((v) => v ?? 0));
  const n = Math.max(1, values.length - 1);
  const pts = values.map((v, i) => `${((i / n) * 100).toFixed(2)},${(38 - ((v ?? 0) / max) * 34).toFixed(2)}`);
  const body = (
    <>
      <div className="stat-label">{title}</div>
      <div className="panel-stat-value">{value}</div>
      {sub ? <div className="muted panel-stat-sub">{sub}</div> : null}
      <svg className={`spark tone-${tone}`} viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true">
        <path className="spark-fill" d={`M0,40L${pts.join("L")}L100,40Z`} />
        <path className="spark-line" d={`M${pts.join("L")}`} />
      </svg>
    </>
  );
  return href ? (
    <Link href={href} className="panel span-3 panel-stat">
      {body}
    </Link>
  ) : (
    <section className="panel span-3 panel-stat">{body}</section>
  );
}

/** Horizontal bars with their values, largest first. */
export function BarGauge({
  rows,
  empty,
  tone = "1",
  unit = "count",
}: {
  rows: { label: string; value: number; href?: string }[];
  empty: string;
  tone?: string;
  unit?: Unit;
}) {
  if (!rows.length) return <p className="empty">{empty}</p>;
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="bar-gauge">
      {rows.map((r, i) => (
        <li key={i}>
          <div className="bar-gauge-row">
            {r.href ? (
              <Link href={r.href} className="truncate" title={r.label}>
                {r.label}
              </Link>
            ) : (
              <span className="truncate" title={r.label}>
                {r.label}
              </span>
            )}
            <strong className="num">{unit === "count" ? r.value.toLocaleString("en-US") : formatValue(unit, r.value)}</strong>
          </div>
          <div className={`bar-gauge-track tone-${tone}`}>
            <span style={{ width: `${(r.value / max) * 100}%` }} />
          </div>
        </li>
      ))}
    </ul>
  );
}
