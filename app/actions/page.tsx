import Link from "next/link";
import { TimeSeries } from "@/components/charts/TimeSeries";
import { CsvButton } from "@/components/CsvButton";
import { FilterBar } from "@/components/FilterBar";
import { Sparkline } from "@/components/Sparkline";
import { Header, Stat, StorageError } from "@/components/ui";
import { listFilterOptions, NO_FILTER_OPTIONS, type FilterOptions } from "@/lib/db";
import { parseFilters } from "@/lib/filters";
import { formatCount, formatMs, formatPercent } from "@/lib/format";
import { getActions, type Actions } from "@/lib/server-actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Actions" };

const ms = (n: number | null) => (n === null ? "—" : formatMs(Math.round(n)));

export default async function ActionsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const filters = parseFilters(await searchParams);
  let data: Actions | null = null;
  let options: FilterOptions = NO_FILTER_OPTIONS;
  let loadError: string | null = null;
  try {
    [data, options] = await Promise.all([getActions(filters), listFilterOptions()]);
  } catch (err) {
    console.error("Failed to load actions:", err);
    loadError = err instanceof Error ? err.message : String(err);
  }
  return (
    <div className="shell">
      <Header current="/actions" />
      <FilterBar filters={filters} options={options} />
      {data ? <ActionsBody data={data} /> : <StorageError message={loadError} />}
    </div>
  );
}

function ActionsBody({ data }: { data: Actions }) {
  if (data.off) return <p className="card empty">Server actions are turned off on this monitor (MONITOR_FEATURES_OFF includes actions).</p>;
  if (!data.rows.length) {
    return (
      <section className="card section">
        <h2>No server actions recorded yet</h2>
        <p>Wrap each server action you want to watch in one line (package 2.0 or later):</p>
        <pre className="code-block">{`"use server";
import { monitorAction } from "@deekshithnb/web-monitor/server";

export const addToCart = monitorAction("addToCart", async (sku: string, qty: number) => {
  // … unchanged …
  if (!inStock) return { error: "Out of stock" }; // counted as a handled failure
  return { ok: true };
});`}</pre>
        <p className="muted">
          Only the name, duration and outcome are kept; arguments and results are never sent. Failure reasons are cleaned of emails,
          numbers and tokens.
        </p>
      </section>
    );
  }
  return (
    <div className="palette">
      <section className="grid" aria-label="Summary">
        <Stat label="Calls" value={formatCount(data.totals.calls)} sub={`${formatCount(data.rows.length)} actions`} />
        <Stat
          label="Failed"
          value={formatPercent(data.totals.failureRate)}
          sub={`${formatCount(data.totals.failures)} calls: handled failures and errors`}
        />
      </section>

      <div className="two-col">
        <section className="card">
          <h2>Calls over time</h2>
          <TimeSeries
            times={data.chart.times}
            stepMs={data.chart.stepMs}
            mode="stacked-bars"
            label="Server action calls over time"
            markers={data.chart.markers}
            series={[{ name: "Calls", values: data.chart.calls, tone: "1" }]}
            legend="none"
          />
        </section>
        <section className="card">
          <h2>
            Failure rate <span className="muted">%, dashed lines are deploys</span>
          </h2>
          <TimeSeries
            times={data.chart.times}
            stepMs={data.chart.stepMs}
            label="Server action failure rate over time (%)"
            markers={data.chart.markers}
            thresholds={[{ value: 5, tone: "warn", label: "5%" }]}
            series={[{ name: "Failed (%)", values: data.chart.failurePercent, tone: "poor" }]}
            legend="none"
          />
        </section>
      </div>

      <section className="card section">
        <h2>
          Actions <span className="muted">{formatCount(data.rows.length)}</span>
          <CsvButton name="server-actions" />
        </h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th className="issue-col">Action</th>
                <th className="num">Calls</th>
                <th className="num">Failed</th>
                <th className="num" title="Typical time (half of calls were faster)">
                  Typical
                </th>
                <th className="num" title="1 in 20 calls took this long or longer">
                  Slowest 5%
                </th>
                <th className="hide-narrow">Top failure reasons</th>
                <th className="hide-narrow">Trend</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.name}>
                  <td>
                    <strong>{r.name}</strong>
                  </td>
                  <td className="num">{formatCount(r.calls)}</td>
                  <td className="num">
                    {r.failures ? <span className={`badge ${r.failureRate >= 0.05 ? "poor" : "warn"}`}>{formatPercent(r.failureRate)}</span> : "0"}
                  </td>
                  <td className="num">{ms(r.p50)}</td>
                  <td className="num">{ms(r.p95)}</td>
                  <td className="hide-narrow">
                    {r.reasons.length ? (
                      r.reasons.map((x) => (
                        <div key={x.reason} className="truncate" title={x.reason}>
                          {x.reason} <span className="muted">· {formatCount(x.count)}</span>
                        </div>
                      ))
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td className="hide-narrow spark-cell">
                    <Sparkline values={r.trend} label={`${r.name} calls over time`} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted section-note">
          Get told when checkout breaks: <Link href="/alerts/rules/new?kind=action_failing">add a “Server action failing” alert</Link>, for example
          5% of 10+ calls in 15 minutes.
        </p>
      </section>
    </div>
  );
}
