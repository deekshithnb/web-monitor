import Link from "next/link";
import { AutoRefresh } from "@/components/AutoRefresh";
import { BarGauge, Panel, StatPanel, VitalGauge } from "@/components/charts/panels";
import { TimeSeries, type Tone } from "@/components/charts/TimeSeries";
import { FilterBar } from "@/components/FilterBar";
import { Time } from "@/components/TimeProvider";
import { Header, StorageError } from "@/components/ui";
import { listFilterOptions, NO_FILTER_OPTIONS, type FilterOptions } from "@/lib/db";
import { filterParams, firstParam, parseFilters, type Filters } from "@/lib/filters";
import { formatBytes, formatCount } from "@/lib/format";
import { THRESHOLDS, VITAL_NAMES, type VitalName } from "@/lib/insights";
import { getMetrics, type Metrics, type Series } from "@/lib/metrics";
import { releaseHref } from "@/lib/releases";

export const dynamic = "force-dynamic";
export const metadata = { title: "Metrics" };

const PERCENTILE_TONES: Tone[] = ["q1", "q2", "q3", "q4"];
const CALL_TONES: Tone[] = ["1", "2", "3", "4"];

const tone = (s: Series, t: Tone, dashed = false) => ({ ...s, tone: t, dashed });

export default async function MetricsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const filters = parseFilters(sp);
  const vitalParam = firstParam(sp.vital);
  const vital: VitalName = vitalParam && vitalParam in THRESHOLDS ? (vitalParam as VitalName) : "LCP";
  let data: Metrics | null = null;
  let options: FilterOptions = NO_FILTER_OPTIONS;
  let loadError: string | null = null;
  try {
    [data, options] = await Promise.all([getMetrics(filters), listFilterOptions()]);
  } catch (err) {
    console.error("Failed to load metrics:", err);
    loadError = err instanceof Error ? err.message : String(err);
  }

  return (
    <div className="shell shell-wide">
      <Header current="/metrics" />
      <FilterBar filters={filters} options={options} hidden={{ vital: vital === "LCP" ? undefined : vital }}>
        <AutoRefresh />
      </FilterBar>
      {data ? <Dashboard d={data} filters={filters} vital={vital} /> : <StorageError message={loadError} />}
    </div>
  );
}

function Dashboard({ d, filters, vital }: { d: Metrics; filters: Filters; vital: VitalName }) {
  const keep = filterParams(filters);
  const withFilters = (path: string, extra: Record<string, string> = {}) => {
    const params = new URLSearchParams(keep);
    for (const [k, v] of Object.entries(extra)) params.set(k, v);
    const q = params.toString();
    return q ? `${path}?${q}` : path;
  };
  // Every time series marks the deploys in the range.
  const markers = d.deploys.map((x) => ({ t: x.t, label: `${x.release}${new Set(d.deploys.map((y) => y.app)).size > 1 ? ` (${x.app})` : ""}` }));
  const chart = { times: d.times, stepMs: d.stepMs, markers };
  const vitalThresholds = (name: VitalName) => {
    const [good, poor] = THRESHOLDS[name];
    return [
      { value: good, tone: "good" as Tone, label: "good" },
      { value: poor, tone: "poor" as Tone, label: "poor" },
    ];
  };
  const failedRequests = d.requests[2].values.map((v, i) => (v ?? 0) + (d.failedNetwork.values[i] ?? 0));
  const errorTotals = d.errors[0].values.map((v, i) => (v ?? 0) + (d.errors[1].values[i] ?? 0));
  const newIssueTotal = d.newIssues.values.reduce<number>((a, v) => a + (v ?? 0), 0);
  const failedBrowser = d.failedNetwork.values.reduce<number>((a, v) => a + (v ?? 0), 0);

  return (
    <div className="dash">
      <StatPanel
        title="Errors"
        value={formatCount(d.totals.errors)}
        sub={`browser and server, ${filters.range}`}
        values={errorTotals}
        tone="poor"
        href={withFilters("/issues")}
      />
      <StatPanel
        title="New issues"
        value={formatCount(newIssueTotal)}
        sub={`${formatCount(d.totals.openIssues)} open in total`}
        values={d.newIssues.values}
        tone="warn"
        href={withFilters("/issues")}
      />
      <StatPanel
        title="Page views"
        value={formatCount(d.totals.pageViews)}
        sub="from the browser script"
        values={d.traffic[0].values}
        tone="1"
        href={withFilters("/performance")}
      />
      <StatPanel
        title="Failed requests"
        value={formatCount(d.totals.failedRequests + failedBrowser)}
        sub={`${formatCount(d.totals.failedRequests)} server, ${formatCount(failedBrowser)} browser`}
        values={failedRequests}
        tone="poor"
        href={withFilters("/requests")}
      />

      <Panel title="Web vitals (p75)" info="75th percentile over the selected range; click a gauge for details">
        <div className="gauges">
          {VITAL_NAMES.map((name) => (
            <VitalGauge
              key={name}
              name={name}
              p75={d.vitals[name].p75}
              samples={d.vitals[name].samples}
              href={withFilters("/performance", { vital: name })}
            />
          ))}
        </div>
      </Panel>

      <Panel span={6} title="Errors" info="Errors per interval, by where they happened">
        <TimeSeries
          {...chart}
          label="Errors over time, browser and server"
          mode="stacked-bars"
          series={[tone(d.errors[0], "1"), tone(d.errors[1], "2")]}
        />
      </Panel>
      <Panel span={6} title="Traffic" info="Page views; the dashed line is the same period before">
        <TimeSeries
          {...chart}
          label="Page views and the previous period"
          mode="area"
          series={[
            tone(d.traffic[0], "1"),
            tone(d.traffic[1], "prev", true),
          ]}
        />
      </Panel>

      <Panel span={6} title="Server requests" info="Requests handled by traced apps, by outcome">
        <TimeSeries
          {...chart}
          label="Server requests by outcome"
          mode="stacked-area"
          series={[tone(d.requests[0], "1"), tone(d.requests[1], "warn"), tone(d.requests[2], "poor")]}
        />
      </Panel>
      <Panel span={6} title="Server response time (p75)">
        <TimeSeries {...chart} label="Server response time p75" unit="ms" series={[tone(d.requestP75, "3")]} legend="none" />
      </Panel>

      <Panel
        span={8}
        title={`Page experience: ${vital} percentiles`}
        info="Each bar shows p50, p75, p90 and p95 of the interval"
        actions={
          <nav className="panel-tabs" aria-label="Web vital">
            {VITAL_NAMES.map((name) => (
              <Link
                key={name}
                href={withFilters("/metrics", name === "LCP" ? {} : { vital: name })}
                aria-current={name === vital ? "true" : undefined}
                scroll={false}
              >
                {name}
              </Link>
            ))}
          </nav>
        }
      >
        <TimeSeries
          {...chart}
          label={`${vital} percentiles over time`}
          mode="overlay-bars"
          unit={vital === "CLS" ? "cls" : "ms"}
          legend="table"
          thresholds={vitalThresholds(vital)}
          series={d.vitals[vital].percentiles.map((s, i) => tone(s, PERCENTILE_TONES[i]))}
        />
      </Panel>
      <Panel span={4} title="Top issues" info="Most events in the selected range">
        <BarGauge
          rows={d.topIssues.map((i) => ({ label: i.title, value: i.count, href: i.id ? `/issues/${i.id}` : undefined }))}
          empty="No errors in this range."
          tone="poor"
        />
      </Panel>

      <div className="vital-row">
        {VITAL_NAMES.map((name) => (
          <section key={name} className="panel">
            <header className="panel-head">
              <h2>
                <Link href={withFilters("/performance", { vital: name })}>{name}</Link> <span className="muted">p75</span>
              </h2>
            </header>
            <TimeSeries
              {...chart}
              label={`${name} p75 over time`}
              unit={name === "CLS" ? "cls" : "ms"}
              height={150}
              legend="none"
              thresholds={vitalThresholds(name)}
              series={[tone(d.vitals[name].percentiles[1], "1")]}
            />
          </section>
        ))}
      </div>

      <Panel span={8} title="Upstream calls (p75)" info="The four most-called services your server talks to">
        <TimeSeries
          {...chart}
          label="Upstream call duration p75"
          unit="ms"
          legend="table"
          series={d.upstream.map((s, i) => tone(s, CALL_TONES[i]))}
        />
      </Panel>
      <Panel span={4} title="Errors by browser">
        <BarGauge rows={d.browsers.map((b) => ({ label: b.name, value: b.count }))} empty="No browser errors in this range." />
      </Panel>
      <Panel span={12} title="Deploys" info="Releases that went live in this range; dashed lines on the charts">
        {d.deploys.length ? (
          <ul className="deploy-list">
            {[...d.deploys].reverse().map((x) => (
              <li key={`${x.app}|${x.env}|${x.release}`}>
                <Link href={releaseHref(x)} className="issue-title">
                  {x.release}
                </Link>
                <span className="muted">
                  {[x.app, x.env].join(" · ")} · <Time at={x.t} />
                  {[x.commit?.slice(0, 8), x.deployedBy ? `by ${x.deployedBy}` : undefined].filter(Boolean).map((part) => ` · ${part}`)}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="empty">No deploys in this range.</p>
        )}
      </Panel>
      <Panel span={12} title="Slowest files (p75)" info="Images, stylesheets, scripts and fonts that took over 1 s or were over 500 KB">
        <BarGauge
          rows={d.slowFiles.map((f) => ({
            label: `${f.name} · ${f.kind}${f.bytes ? ` · ${formatBytes(f.bytes)}` : ""} · ${formatCount(f.count)} page views`,
            value: Math.round(f.p75 ?? 0),
          }))}
          unit="ms"
          empty="No slow or large files in this range."
          tone="warn"
        />
      </Panel>
    </div>
  );
}
