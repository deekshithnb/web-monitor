import { Diagnosis } from "@/components/Diagnosis";
import { FilterBar } from "@/components/FilterBar";
import { RouteCachingSection } from "@/components/RouteCaching";
import { BackLink, BarChart, FactCard, Header, StorageError, Table } from "@/components/ui";
import { performanceHref, VitalCards, vitalHint } from "@/components/vitals";
import { listFilterOptions, NO_FILTER_OPTIONS, type FilterOptions } from "@/lib/db";
import { diagnose } from "@/lib/diagnosis";
import { formatBucket, formatBytes, formatCount, formatMs, formatPercent, formatVital } from "@/lib/format";
import type { VitalName } from "@/lib/insights";
import {
  getRoutePerformance,
  parsePerformanceParams,
  type PerformanceParams,
  type RoutePerformance,
} from "@/lib/performance";
import { getRouteCaching, type RouteCaching } from "@/lib/route-caching";

export const dynamic = "force-dynamic";
export const metadata = { title: "Route performance" };

const TARGET_TITLES: [VitalName, string][] = [
  ["LCP", "Largest element (LCP)"],
  ["INP", "Slowest interaction target (INP)"],
  ["CLS", "Element that shifted most (CLS)"],
];

export default async function RoutePerformancePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const p = parsePerformanceParams(await searchParams);
  const route = p.route ?? "/";
  let data: RoutePerformance | null = null;
  let caching: RouteCaching | null = null;
  let options: FilterOptions = NO_FILTER_OPTIONS;
  let loadError: string | null = null;
  try {
    [data, options, caching] = await Promise.all([getRoutePerformance({ ...p, route }), listFilterOptions(), getRouteCaching(p.filters, route)]);
  } catch (err) {
    console.error("Failed to load route performance:", err);
    loadError = err instanceof Error ? err.message : String(err);
  }

  return (
    <div className="shell">
      <Header current="/performance" />
      <BackLink href={performanceHref(p, { route: "" })}>All routes</BackLink>
      <h2 className="issue-heading">{route}</h2>
      <FilterBar filters={p.filters} options={options} hidden={{ route, vital: p.vital, sort: p.sort }} />
      {data ? <RouteBody data={data} p={{ ...p, route }} caching={caching} /> : <StorageError message={loadError} />}
    </div>
  );
}

function RouteBody({ data, p, caching }: { data: RoutePerformance; p: PerformanceParams; caching: RouteCaching | null }) {
  const range = p.filters.range;
  return (
    <>
      <section className="grid" aria-label="Summary">
        <FactCard label="Page views" value={formatCount(data.views)} />
        <FactCard label="Page load p75" value={formatMs(data.load.p75)} />
        <FactCard label="DOMContentLoaded p75" value={formatMs(data.load.domContentLoaded)} />
        <FactCard label="Long tasks" value={formatCount(data.longTasks.count)} />
        <FactCard label="Blocking time" value={formatMs(data.longTasks.blockingMs)} />
        <FactCard label="Long task p75" value={formatMs(data.longTasks.p75)} />
      </section>

      <VitalCards summary={data.summary} selected={p.vital} hrefFor={(vital) => performanceHref(p, { vital })} />

      <Diagnosis
        scope="this page"
        issues={diagnose({ summary: data.summary, breakdown: data.breakdown, longTasks: data.longTasks, views: data.views, files: data.files })}
      />

      {caching ? <RouteCachingSection data={caching} title="Caching and page size for this page" /> : null}

      <div className="two-col">
        <section className="card">
          <h2>
            {p.vital} p75 over time <span className="muted">{vitalHint(p.vital)}</span>
          </h2>
          {data.summary[p.vital].samples ? (
            <BarChart
              buckets={data.trend}
              label={`${p.vital} p75 over time`}
              formatBucket={formatBucket(range)}
              formatValue={(n) => formatVital(p.vital, n)}
            />
          ) : (
            <p className="empty">No {p.vital} samples in this time range.</p>
          )}
        </section>
        <section className="card">
          <h2>Page views over time</h2>
          {data.views ? (
            <BarChart buckets={data.viewChart} label="Page views over time" formatBucket={formatBucket(range)} />
          ) : (
            <p className="empty">No page views in this time range.</p>
          )}
        </section>
      </div>

      <section className="grid breakdowns" aria-label="Elements behind the vitals">
        {TARGET_TITLES.map(([name, title]) => (
          <div key={name} className="card">
            <h2>{title}</h2>
            <Table
              empty="No element recorded."
              head={["Element", "Samples", "p75"]}
              numeric={[1, 2]}
              rows={(data.targets[name] ?? []).map((t) => [
                <code key="t" className="truncate" title={t.target}>
                  {t.target}
                </code>,
                formatCount(t.samples),
                formatVital(name, t.p75),
              ])}
            />
          </div>
        ))}
      </section>

      <section className="card">
        <h2>
          Slow files on this route{" "}
          <span className="muted">images, stylesheets, scripts and fonts over 1 s or 500 KB</span>
        </h2>
        <Table
          empty="No slow or large files recorded on this route."
          head={["File", "Kind", "Page views", "p75", "Size", "Blocked rendering"]}
          numeric={[2, 3, 4, 5]}
          rows={data.files.map((f) => [
            <span key="n" className="truncate" title={f.name}>
              {f.name}
            </span>,
            f.kind,
            formatCount(f.count),
            formatMs(f.p75),
            f.bytes ? formatBytes(f.bytes) : "—",
            f.blocking ? formatPercent(f.blocking) : "—",
          ])}
        />
      </section>

      <section className="card">
        <h2>Slowest browser requests on this route</h2>
        <Table
          empty="No fetch or XHR calls recorded on this route."
          head={["Target", "Calls", "p75", "Failures"]}
          numeric={[1, 2, 3]}
          rows={data.network.map((n) => [
            <span key="n" className="truncate" title={n.name}>
              {n.name}
            </span>,
            formatCount(n.calls),
            formatMs(n.p75),
            n.failures ? <span key="f" className="badge poor">{n.failures}</span> : "0",
          ])}
        />
      </section>
    </>
  );
}
