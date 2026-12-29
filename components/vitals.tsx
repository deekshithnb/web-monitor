import Link from "next/link";
import { formatCount, formatVital } from "@/lib/format";
import { VITAL_NAMES, type VitalName } from "@/lib/insights";
import type { Rating } from "@/lib/overview";
import type { PerformanceParams, VitalSummary } from "@/lib/performance";

export const RATING_LABEL: Record<Rating, string> = { good: "good", warn: "needs work", poor: "poor", "no-data": "no data" };

const pct = (share: number) => `${Math.round(share * 100)}%`;

/** One card per vital: p75, its rating, and the share of good / needs work / poor samples. */
export function VitalCards({
  summary,
  selected,
  hrefFor,
}: {
  summary: Record<VitalName, VitalSummary>;
  selected: VitalName;
  hrefFor: (vital: VitalName) => string;
}) {
  return (
    <section className="grid" aria-label="Web vitals">
      {VITAL_NAMES.map((name) => {
        const v = summary[name];
        return (
          <Link
            key={name}
            href={hrefFor(name)}
            className="card card-link"
            aria-current={name === selected ? "true" : undefined}
            title={VITAL_CARD_HINT}
          >
            <div className="stat-label">{name}</div>
            <div className="stat-value">{formatVital(name, v.p75)}</div>
            <div className="stat-sub">
              <span className={`badge ${v.rating}`}>{RATING_LABEL[v.rating]}</span> {formatCount(v.samples)} samples
            </div>
            {v.samples ? (
              <div
                className="split-bar"
                role="img"
                aria-label={`${pct(v.split.good)} good, ${pct(v.split.warn)} needs work, ${pct(v.split.poor)} poor`}
              >
                <span className="split-good" style={{ width: pct(v.split.good) }} />
                <span className="split-warn" style={{ width: pct(v.split.warn) }} />
                <span className="split-poor" style={{ width: pct(v.split.poor) }} />
              </div>
            ) : null}
          </Link>
        );
      })}
    </section>
  );
}

/** What a vital card's figure means, shown on hover: its 75th percentile. */
export const VITAL_CARD_HINT = "For most visits: 3 in 4 measured visits were this fast or faster";

/** A p75 value as a coloured badge, or a dash without samples. */
export function VitalValue({ name, value }: { name: VitalName; value?: { p75: number; rating: Rating } }) {
  if (!value) return <span className="muted">—</span>;
  return <span className={`badge ${value.rating}`}>{formatVital(name, value.p75)}</span>;
}

/** Link to the Performance list, or to one route when `route` is set, keeping the filters. */
export function performanceHref(p: PerformanceParams, changes: Partial<Record<"vital" | "sort" | "route", string>> = {}) {
  const values: Record<string, string | undefined> = {
    range: p.filters.range,
    env: p.filters.env,
    release: p.filters.release,
    vital: p.vital,
    sort: p.sort,
    route: p.route,
    ...changes,
  };
  const defaults: Record<string, string> = { range: "24h", env: "all", release: "all", vital: "LCP", sort: "views" };
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(values)) if (v && v !== defaults[k]) params.set(k, v);
  const path = values.route ? "/performance/route" : "/performance";
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

const HINTS: Record<VitalName, string> = {
  LCP: "time until the main content shows",
  INP: "delay after a click or key press",
  CLS: "how much the layout jumps",
  FCP: "time until anything shows",
  TTFB: "time until the server answers",
};

export const vitalHint = (name: VitalName) => HINTS[name];
