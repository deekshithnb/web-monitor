import Link from "next/link";
import { TimeSeries, type Tone } from "@/components/charts/TimeSeries";
import { CsvButton } from "@/components/CsvButton";
import { FilterBar } from "@/components/FilterBar";
import { Sparkline } from "@/components/Sparkline";
import { Header, Stat, StorageError } from "@/components/ui";
import { getEvents, parseEventParams, type EventParams, type Events } from "@/lib/business-events";
import { listFilterOptions, NO_FILTER_OPTIONS, type FilterOptions } from "@/lib/db";
import { formatCount, formatPercent } from "@/lib/format";

export const dynamic = "force-dynamic";
export const metadata = { title: "Events" };

const TONES: Tone[] = ["1", "3", "4", "5", "7"];
const number = (n: number) => (Math.abs(n) >= 1000 ? formatCount(Math.round(n)) : String(Math.round(n * 100) / 100));

function change(now: number, before: number) {
  if (!before) return now ? "new" : "—";
  const c = now / before - 1;
  return `${c >= 0 ? "▲" : "▼"} ${formatPercent(Math.abs(c))}`;
}

export default async function EventsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const p = parseEventParams(await searchParams);
  let data: Events | null = null;
  let options: FilterOptions = NO_FILTER_OPTIONS;
  let loadError: string | null = null;
  try {
    [data, options] = await Promise.all([getEvents(p), listFilterOptions()]);
  } catch (err) {
    console.error("Failed to load events:", err);
    loadError = err instanceof Error ? err.message : String(err);
  }
  const names = data && !data.off ? data.rows.map((r) => r.name) : [];
  return (
    <div className="shell">
      <Header current="/events" />
      <FilterBar filters={p.filters} options={options}>
        {names.length > 1 ? (
          <>
            <label>
              <span className="muted">Conversion from</span>
              <select name="from" defaultValue={p.from ?? ""}>
                <option value="">—</option>
                {names.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span className="muted">to</span>
              <select name="to" defaultValue={p.to ?? ""}>
                <option value="">—</option>
                {names.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
          </>
        ) : null}
      </FilterBar>
      {data ? <EventsBody data={data} p={p} /> : <StorageError message={loadError} />}
    </div>
  );
}

function EventsBody({ data, p }: { data: Events; p: EventParams }) {
  if (data.off) return <p className="card empty">Business events are turned off on this monitor (MONITOR_FEATURES_OFF includes events).</p>;
  if (!data.rows.length) {
    return (
      <section className="card section">
        <h2>No business events yet</h2>
        <p>Add a few calls in server code where things happen (package 2.0 or later):</p>
        <pre className="code-block">{`import { track } from "@deekshithnb/web-monitor/server";

track("checkout_started", { items: 3 });
track("order_placed", { total: 64.99, items: 3, payment: "card" });
track("payment_failed", { reason: "declined" });`}</pre>
        <p className="muted">
          Sent from the server, so consent banners and ad blockers don&apos;t affect it. Only numbers, true/false and short words are kept;
          properties that look like personal or payment data (email, name, address, card, phone, ids) are dropped.
        </p>
      </section>
    );
  }
  const top = data.rows.slice(0, 4);
  return (
    <div className="palette">
      <section className="grid" aria-label="Events">
        {top.map((r) => (
          <Stat key={r.name} label={r.name} value={formatCount(r.count)} sub={`${change(r.count, r.previous)} vs previous period`} />
        ))}
        {data.conversion ? (
          <Stat
            label={`${data.conversion.from} → ${data.conversion.to}`}
            title="Share of the first event followed by the second in the same period"
            value={data.conversion.rate === null ? "—" : formatPercent(data.conversion.rate)}
            sub="conversion"
          />
        ) : null}
      </section>

      <section className="card section">
        <h2>
          Events over time <span className="muted">with errors and deploys, to see whether a drop lines up with a problem</span>
        </h2>
        <TimeSeries
          times={data.chart.times}
          stepMs={data.chart.stepMs}
          label="Business events and errors over time"
          markers={data.chart.markers}
          series={[
            ...top.map((r, i) => ({ name: r.name, values: r.trend, tone: TONES[i] })),
            { name: "errors", values: data.chart.errors, tone: "poor" as Tone, dashed: true },
          ]}
        />
      </section>

      {data.conversion ? (
        <section className="card section">
          <h2>
            Conversion {data.conversion.from} → {data.conversion.to} <span className="muted">%, per time bucket</span>
          </h2>
          <TimeSeries
            times={data.chart.times}
            stepMs={data.chart.stepMs}
            label={`Conversion from ${data.conversion.from} to ${data.conversion.to} (%)`}
            markers={data.chart.markers}
            series={[{ name: "Conversion (%)", values: data.conversion.series, tone: "3" }]}
            legend="none"
          />
        </section>
      ) : names(data).length > 1 ? (
        <p className="muted section-note">Pick two events in the filter bar (for example checkout_started → order_placed) to see the conversion between them.</p>
      ) : null}

      <section className="card section">
        <h2>
          All events <span className="muted">{formatCount(data.rows.length)}</span>
          <CsvButton name="business-events" />
        </h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th className="issue-col">Event</th>
                <th className="num">Count</th>
                <th className="num">vs previous</th>
                <th className="hide-narrow">Numbers</th>
                <th className="hide-narrow">Most common values</th>
                <th className="hide-narrow">Trend</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.name}>
                  <td>
                    <strong>{r.name}</strong>
                  </td>
                  <td className="num">{formatCount(r.count)}</td>
                  <td className="num">{change(r.count, r.previous)}</td>
                  <td className="hide-narrow">
                    {r.numbers.length
                      ? r.numbers.map((n) => (
                          <div key={n.name}>
                            {n.name}: {number(n.sum)} total <span className="muted">· {number(n.avg)} avg</span>
                          </div>
                        ))
                      : <span className="muted">—</span>}
                  </td>
                  <td className="hide-narrow">
                    {r.categories.length
                      ? r.categories.map((c) => (
                          <div key={c.name} className="truncate">
                            {c.name}: {c.values.map((v) => `${v.value} ${formatCount(v.count)}`).join(", ")}
                          </div>
                        ))
                      : <span className="muted">—</span>}
                  </td>
                  <td className="hide-narrow spark-cell">
                    <Sparkline values={r.trend} label={`${r.name} over time`} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted section-note">
          Know when orders stop: <Link href={`/alerts/rules/new?kind=event_absent`}>add an “Event missing” alert</Link>, for example no
          order_placed in 30 minutes.{p.filters.release !== "all" ? " The release filter does not apply to events." : ""}
        </p>
      </section>
    </div>
  );
}

const names = (data: Extract<Events, { off: false }>) => data.rows.map((r) => r.name);
