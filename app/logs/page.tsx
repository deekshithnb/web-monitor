import Link from "next/link";
import { AutoRefresh } from "@/components/AutoRefresh";
import { FilterBar } from "@/components/FilterBar";
import { TimeSeries, type Tone } from "@/components/charts/TimeSeries";
import { Time } from "@/components/TimeProvider";
import { Header, StorageError } from "@/components/ui";
import { listFilterOptions, NO_FILTER_OPTIONS, type FilterOptions } from "@/lib/db";
import { formatCount } from "@/lib/format";
import {
  LEVEL_OPTIONS,
  listLogs,
  PAGE_SIZE,
  parseLogParams,
  SOURCE_OPTIONS,
  type LogList,
  type LogListParams,
} from "@/lib/logs";
import type { LogLevel } from "@/lib/types";

export const dynamic = "force-dynamic";

const LEVEL_TONES: Record<LogLevel, Tone> = { error: "poor", warn: "warn", info: "1", debug: "prev" };
export const metadata = { title: "Logs" };

function logsHref(p: LogListParams, page: number) {
  const params = new URLSearchParams();
  const values: Record<string, string> = {
    range: p.filters.range,
    env: p.filters.env,
    release: p.filters.release,
    q: p.q,
    level: p.level,
    source: p.source,
    page: String(page),
  };
  const defaults: Record<string, string> = { range: "24h", env: "all", release: "all", q: "", level: "all", source: "all", page: "1" };
  for (const [k, v] of Object.entries(values)) if (v !== defaults[k]) params.set(k, v);
  const qs = params.toString();
  return qs ? `/logs?${qs}` : "/logs";
}

export default async function LogsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const p = parseLogParams(await searchParams);
  let data: LogList | null = null;
  let options: FilterOptions = NO_FILTER_OPTIONS;
  let loadError: string | null = null;
  try {
    [data, options] = await Promise.all([listLogs(p), listFilterOptions()]);
  } catch (err) {
    console.error("Failed to load logs:", err);
    loadError = err instanceof Error ? err.message : String(err);
  }

  return (
    <div className="shell">
      <Header current="/logs" />
      <FilterBar filters={p.filters} options={options}>
        <label>
          <span className="muted">Level</span>
          <select name="level" defaultValue={p.level}>
            {LEVEL_OPTIONS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className="muted">Source</span>
          <select name="source" defaultValue={p.source}>
            {SOURCE_OPTIONS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="grow">
          <span className="muted">Search</span>
          <input type="search" name="q" defaultValue={p.q} placeholder="Text in the message" />
        </label>
        <AutoRefresh />
      </FilterBar>

      {data ? <LogSection data={data} p={p} /> : <StorageError message={loadError} />}
    </div>
  );
}

function LogSection({ data, p }: { data: LogList; p: LogListParams }) {
  const pages = Math.max(1, Math.ceil(data.total / PAGE_SIZE));
  return (
    <section className="card">
      <h2>
        Log lines <span className="muted">{formatCount(data.total)}</span>
      </h2>
      {data.total ? (
        <div className="dash-chart">
          <TimeSeries
            times={data.chart.times}
            stepMs={data.chart.stepMs}
            markers={data.chart.markers}
            mode="stacked-bars"
            label="Log lines over time, by level"
            series={data.chart.series.map((s) => ({ ...s, tone: LEVEL_TONES[s.level] }))}
          />
        </div>
      ) : null}
      {data.logs.length ? (
        <div role="list">
          {data.logs.map(({ attrs: { stack, ...attrs } = {}, ...l }) => (
            <details key={l.id} className="occurrence log-row" role="listitem">
              <summary>
                <span className="muted nowrap">{<Time at={l.ts} />}</span>
                <span className={`badge level-${l.level}`}>{l.level}</span>
                <span className="log-message">{l.message}</span>
              </summary>
              <div className="occurrence-body">
                {/* A logged error's stack reads best under the message. */}
                <pre>{typeof stack === "string" ? `${l.message}\n${stack}` : l.message}</pre>
                <dl className="kv">
                  <Fact label="Source" value={l.source} />
                  <Fact label="Route" value={l.route} />
                  <Fact label="Environment" value={l.env} />
                  <Fact label="Release" value={l.release} />
                  <Fact label="Host" value={l.host} />
                  {Object.entries(attrs).map(([k, v]) => (
                    <Fact key={k} label={k} value={typeof v === "string" ? v : JSON.stringify(v)} />
                  ))}
                </dl>
                {l.traceId ? <Link href={`/traces/${l.traceId}`}>Open the request trace</Link> : null}
              </div>
            </details>
          ))}
        </div>
      ) : (
        <p className="empty">
          No log lines match. Server logs appear once the site sends them (see the integration guide); browser
          console.error calls are recorded by the monitor script.
        </p>
      )}

      {pages > 1 ? (
        <nav className="pager" aria-label="Pages">
          {p.page > 1 ? <Link href={logsHref(p, p.page - 1)}>Previous</Link> : <span />}
          <span className="muted">
            Page {p.page} of {pages}
          </span>
          {p.page < pages ? <Link href={logsHref(p, p.page + 1)}>Next</Link> : <span />}
        </nav>
      ) : null}
    </section>
  );
}

function Fact({ label, value }: { label: string; value: string | undefined }) {
  if (!value) return null;
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}
