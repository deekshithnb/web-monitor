import Link from "next/link";
import { TimeSeries } from "@/components/charts/TimeSeries";
import { FilterBar } from "@/components/FilterBar";
import { Rich } from "@/components/Rich";
import { Header, Stat, StorageError } from "@/components/ui";
import { listFilterOptions, NO_FILTER_OPTIONS, type FilterOptions } from "@/lib/db";
import { parseFilters } from "@/lib/filters";
import { formatBytes, formatCount, formatMs, formatPercent } from "@/lib/format";
import { getServerHealth, type ServerHealth } from "@/lib/server-health";

export const dynamic = "force-dynamic";
export const metadata = { title: "Server" };

const TONE_LABEL = { good: "Healthy", warn: "Needs work", poor: "Problem" } as const;
const DROP_LABEL: Record<string, string> = {
  queue: "queue full",
  names: "over the name limits",
  schema: "event or property not allowed",
  retries: "monitor unreachable after retries",
  rejected: "rejected by the monitor",
};

const bytes = (n: number | null) => (n === null ? "—" : formatBytes(Math.round(n)));

export default async function ServerPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const filters = parseFilters(await searchParams);
  let data: ServerHealth | null = null;
  let options: FilterOptions = NO_FILTER_OPTIONS;
  let loadError: string | null = null;
  try {
    [data, options] = await Promise.all([getServerHealth(filters), listFilterOptions()]);
  } catch (err) {
    console.error("Failed to load server health:", err);
    loadError = err instanceof Error ? err.message : String(err);
  }
  return (
    <div className="shell">
      <Header current="/server" />
      <FilterBar filters={filters} options={options} />
      {data ? <ServerBody data={data} /> : <StorageError message={loadError} />}
    </div>
  );
}

function ServerBody({ data }: { data: ServerHealth }) {
  if (data.off) return <p className="card empty">Server health is turned off on this monitor (MONITOR_FEATURES_OFF includes health).</p>;
  if (!data.samples) {
    return (
      <section className="card section">
        <h2>No server health data yet</h2>
        <p>
          It comes from the site&apos;s server with package <code>@deekshithnb/web-monitor</code> 2.0 or later, with no code change:
          instrumentation.ts already re-exports <code>register</code>. Samples arrive every 30–60 seconds while the server runs, and with
          each request on serverless hosts.
        </p>
        <p className="muted">
          Check <code>/api/web-monitor/status</code> on the site: <code>features.health</code> should be true. Turn it off with{" "}
          <code>WEB_MONITOR_SERVER_HEALTH=false</code>.
        </p>
      </section>
    );
  }
  const m = data.monitoring;
  const drops = Object.entries(m.drops).filter(([, n]) => n > 0);
  return (
    <div className="palette">
      <section className="card section diagnosis">
        <h2>
          Is it our server or the backend? <span className="muted">from server health and backend call times</span>
        </h2>
        <ol className="diag-list">
          {data.verdict.map((f) => (
            <li key={f.title} className="diag-issue">
              <div className="diag-head">
                <span className={`badge ${f.tone}`}>{TONE_LABEL[f.tone]}</span>
                <strong>{f.title}</strong>
              </div>
              <p className="diag-meaning">
                <Rich text={f.what} />
              </p>
              <div className="diag-why">
                <div className="stat-label">Why it matters</div>
                <p>{f.why}</p>
              </div>
              <div className="diag-fix">
                <div className="stat-label">What to do</div>
                <p>
                  <Rich text={f.fix} />
                </p>
              </div>
            </li>
          ))}
        </ol>
      </section>

      <section className="grid" aria-label="Server health">
        <Stat label="Instances" value={formatCount(data.instancesNow)} sub={`running now · ${formatCount(data.instancesInRange)} in this range`} />
        <Stat label="Memory (RSS)" value={bytes(data.memory.rss)} sub={`average · highest ${bytes(data.memory.rssMax)}`} />
        <Stat label="Heap used" value={bytes(data.memory.heap)} sub={`average · highest ${bytes(data.memory.heapMax)}`} />
        <Stat
          label="Event-loop delay"
          title="How long requests waited for the server's JavaScript to be free (p99 per sample)"
          value={data.eld.p99Avg === null ? "—" : formatMs(Math.round(data.eld.p99Avg))}
          sub={`average p99 · worst ${data.eld.p99Max === null ? "—" : formatMs(Math.round(data.eld.p99Max))}`}
        />
        <Stat label="CPU" value={data.cpu.avg === null ? "—" : formatPercent(data.cpu.avg)} sub={`average · highest ${data.cpu.max === null ? "—" : formatPercent(data.cpu.max)}`} />
        <Stat
          label="Cold starts"
          value={formatCount(data.coldStarts)}
          sub={data.coldShare === null ? "new instances" : `${formatPercent(data.coldShare)} of page requests`}
        />
        <Stat
          label="Backend calls"
          title="Calls to other services (Magento, GraphQL), for most calls (3 in 4)"
          value={data.upstream.p75 === null ? "—" : formatMs(Math.round(data.upstream.p75))}
          sub={`${formatCount(data.upstream.calls)} calls · ${formatCount(data.upstream.failed)} failed`}
          href="/requests"
        />
      </section>

      <div className="two-col">
        <section className="card">
          <h2>Memory</h2>
          <TimeSeries
            times={data.chart.times}
            stepMs={data.chart.stepMs}
            label="Memory over time (MB)"
            series={[
              { ...data.chart.memory[0], tone: "1" },
              { ...data.chart.memory[1], tone: "3" },
            ]}
          />
        </section>
        <section className="card">
          <h2>
            Event-loop delay <span className="muted">p99, worst instance</span>
          </h2>
          <TimeSeries
            times={data.chart.times}
            stepMs={data.chart.stepMs}
            unit="ms"
            label="Event-loop delay p99 over time"
            thresholds={[{ value: 100, tone: "warn", label: "busy" }]}
            series={[{ ...data.chart.eld, tone: "2" }]}
            legend="none"
          />
        </section>
        <section className="card">
          <h2>
            CPU <span className="muted">average share of the machine, %</span>
          </h2>
          <TimeSeries times={data.chart.times} stepMs={data.chart.stepMs} label="CPU over time (%)" series={[{ ...data.chart.cpu, tone: "4" }]} legend="none" />
        </section>
        <section className="card">
          <h2>Memory leak check</h2>
          {data.leaks.length ? (
            <ul className="health-list">
              {data.leaks.map((l) => (
                <li key={l.inst}>
                  <span className="badge warn">Possible leak</span> Instance <code>{l.inst}</code>: heap grew {l.growthMB} MB over {l.minutes} min (about{" "}
                  {l.mbPerHour} MB an hour) without falling back.
                  <div className="muted">
                    Look for caches or lists in module scope that only grow (per-request data kept in a Map, listeners added on every
                    request). It restarts with each deploy or new instance, so a leak may show up only on busy days.
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">
              No sign of a leak: heap use is not rising steadily on any instance. Checked over the last 6 hours; it needs 12+ samples
              over 30+ minutes and 64 MB of steady growth before it says so.
            </p>
          )}
        </section>
      </div>

      <section className="card section">
        <h2>
          Monitoring itself <span className="muted">is anything being lost on the way?</span>
        </h2>
        <ul className="health-list">
          <li>
            {drops.length ? (
              <>
                <span className="badge warn">Dropped</span> {drops.map(([k, n]) => `${formatCount(n)} ${DROP_LABEL[k] ?? k}`).join(" · ")}
              </>
            ) : (
              <>
                <span className="badge good">Nothing dropped</span> by the site&apos;s package in this range.
              </>
            )}
          </li>
          <li>
            Sending to the monitor takes {m.sendMs === null ? "—" : formatMs(Math.round(m.sendMs))} on average; at most {formatCount(m.queuedMax)} items waited.
            {m.sampleRate !== null ? ` ${formatPercent(m.sampleRate)} of requests are traced in full.` : ""}
          </li>
          <li>
            The monitor ignored {formatCount(m.intake.duplicate)} repeated batches (retries), folded {formatCount(m.intake.limited)} names over the limits into
            &quot;(other)&quot;, and left out {formatCount(m.intake.invalid)} unusable and {formatCount(m.intake.featureOff)} switched-off items (all time).{" "}
            <Link href="/">Overview</Link> shows whether data is arriving.
          </li>
        </ul>
      </section>
    </div>
  );
}
