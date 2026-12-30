import Link from "next/link";
import { CsvButton } from "@/components/CsvButton";
import { Diagnosis } from "@/components/Diagnosis";
import { FilterBar } from "@/components/FilterBar";
import { RouteCachingSection } from "@/components/RouteCaching";
import { BarChart, FactCard, Header, StorageError } from "@/components/ui";
import { performanceHref, VitalCards, vitalHint, VitalValue } from "@/components/vitals";
import { listFilterOptions, NO_FILTER_OPTIONS, type FilterOptions } from "@/lib/db";
import { diagnose } from "@/lib/diagnosis";
import { formatBucket, formatCount, formatMs, formatVital } from "@/lib/format";
import { VITAL_NAMES } from "@/lib/insights";
import { getPerformance, parsePerformanceParams, SORT_OPTIONS, type Performance, type PerformanceParams } from "@/lib/performance";
import { getRouteCaching, type RouteCaching } from "@/lib/route-caching";

export const dynamic = "force-dynamic";
export const metadata = { title: "Performance" };

export default async function PerformancePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const p = { ...parsePerformanceParams(await searchParams), route: undefined };
  let data: Performance | null = null;
  let caching: RouteCaching | null = null;
  let options: FilterOptions = NO_FILTER_OPTIONS;
  let loadError: string | null = null;
  try {
    [data, options, caching] = await Promise.all([getPerformance(p), listFilterOptions(), getRouteCaching(p.filters)]);
  } catch (err) {
    console.error("Failed to load performance:", err);
    loadError = err instanceof Error ? err.message : String(err);
  }

  return (
    <div className="shell">
      <Header current="/performance" />
      <FilterBar filters={p.filters} options={options} hidden={{ vital: p.vital }}>
        <label>
          <span className="muted">Sort routes</span>
          <select name="sort" defaultValue={p.sort}>
            {SORT_OPTIONS.map(([value, label]) => (
              <option key={value} value={value}>
                {value === "worst" ? `${label} (${p.vital})` : label}
              </option>
            ))}
          </select>
        </label>
      </FilterBar>
      {data ? <PerformanceBody data={data} p={p} caching={caching} /> : <StorageError message={loadError} />}
    </div>
  );
}

function PerformanceBody({ data, p, caching }: { data: Performance; p: PerformanceParams; caching: RouteCaching | null }) {
  return (
    <>
      <VitalCards summary={data.summary} selected={p.vital} hrefFor={(vital) => performanceHref(p, { vital })} />

      <Diagnosis
        scope="the site"
        issues={diagnose({
          summary: data.summary,
          breakdown: data.breakdown,
          longTasks: data.longTasks,
          views: data.routes.reduce((a, r) => a + r.views, 0),
        })}
      />

      {caching ? <RouteCachingSection data={caching} /> : null}

      <section className="grid" aria-label="Page load">
        <FactCard label="Page load p75" value={formatMs(data.load.p75)} />
        <FactCard label="DOMContentLoaded p75" value={formatMs(data.load.domContentLoaded)} />
        <FactCard label="Full page loads measured" value={formatCount(data.load.samples)} />
      </section>

      <section className="card section">
        <h2>
          {p.vital} p75 over time <span className="muted">{vitalHint(p.vital)}</span>
        </h2>
        {data.summary[p.vital].samples ? (
          <BarChart
            buckets={data.trend}
            label={`${p.vital} p75 over time`}
            formatBucket={formatBucket(p.filters.range)}
            formatValue={(n) => formatVital(p.vital, n)}
          />
        ) : (
          <p className="empty">No {p.vital} samples in this time range.</p>
        )}
      </section>

      <section className="card">
        <h2>
          Routes <span className="muted">{formatCount(data.totalRoutes)}</span>
          <CsvButton name="performance-routes" />
        </h2>
        {data.routes.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th className="issue-col">Route</th>
                  <th className="num">Views</th>
                  <th className="num" title="Full page load time, p75: until the browser's load event finished">
                    Load time
                  </th>
                  {VITAL_NAMES.map((name) => (
                    <th key={name} className={`num${name === p.vital ? "" : " hide-narrow"}`}>
                      {name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.routes.map((r) => (
                  <tr key={r.route}>
                    <td>
                      <Link href={performanceHref(p, { route: r.route })} className="issue-title truncate" title={r.route}>
                        {r.route}
                      </Link>
                    </td>
                    <td className="num">{formatCount(r.views)}</td>
                    <td className="num" title={r.load ? `${formatCount(r.load.samples)} page loads` : undefined}>
                      {formatMs(r.load?.p75 ?? null)}
                    </td>
                    {VITAL_NAMES.map((name) => (
                      <td key={name} className={`num${name === p.vital ? "" : " hide-narrow"}`}>
                        <VitalValue name={name} value={r.vitals[name]} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="empty">No page views or vitals in this time range. They come from the browser script.</p>
        )}
        {data.totalRoutes > data.routes.length ? (
          <p className="muted">Showing the first {data.routes.length} routes.</p>
        ) : null}
      </section>
    </>
  );
}
