import Link from "next/link";
import { BarGauge } from "@/components/charts/panels";
import { TimeSeries, type Tone } from "@/components/charts/TimeSeries";
import { CsvButton } from "@/components/CsvButton";
import { FilterBar } from "@/components/FilterBar";
import { LiveDevices } from "@/components/LiveDevices";
import { Header, StorageError } from "@/components/ui";
import { VitalValue } from "@/components/vitals";
import { listFilterOptions, NO_FILTER_OPTIONS, type FilterOptions } from "@/lib/db";
import { DEVICE_LABEL, getDevices, parseDeviceParams, type DeviceKey, type DeviceParams, type Devices, type GroupRow } from "@/lib/devices";
import { filterParams } from "@/lib/filters";
import { formatCount, formatMs, formatPercent } from "@/lib/format";
import { VITAL_NAMES } from "@/lib/insights";
import { getLiveDevices, type LiveDevices as LiveData } from "@/lib/live";
import { DEVICES } from "@/lib/types";

export const dynamic = "force-dynamic";
export const metadata = { title: "Devices" };

const DEVICE_TONE: Record<DeviceKey, Tone> = { mobile: "1", desktop: "2", tablet: "3", unknown: "prev" };

export default async function DevicesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const p = parseDeviceParams(await searchParams);
  let data: Devices | null = null;
  let live: LiveData | null = null;
  let options: FilterOptions = NO_FILTER_OPTIONS;
  let loadError: string | null = null;
  try {
    [data, live, options] = await Promise.all([getDevices(p), getLiveDevices(p.filters.env).catch(() => null), listFilterOptions()]);
  } catch (err) {
    console.error("Failed to load devices:", err);
    loadError = err instanceof Error ? err.message : String(err);
  }

  return (
    <div className="shell">
      <Header current="/devices" />
      <FilterBar filters={p.filters} options={options}>
        <label>
          <span className="muted">Device</span>
          <select name="device" defaultValue={p.device}>
            <option value="all">All</option>
            {DEVICES.map((d) => (
              <option key={d} value={d}>
                {DEVICE_LABEL[d]}
              </option>
            ))}
          </select>
        </label>
      </FilterBar>
      {data ? (
        <>
          <LiveDevices initial={live} env={p.filters.env} />
          <DevicesBody data={data} p={p} />
        </>
      ) : (
        <StorageError message={loadError} />
      )}
    </div>
  );
}

function DevicesBody({ data, p }: { data: Devices; p: DeviceParams }) {
  const hrefFor = (device: DeviceKey | "all") => {
    const params = filterParams(p.filters);
    if (device !== "all" && device !== "unknown") params.set("device", device);
    const q = params.toString();
    return q ? `/devices?${q}` : "/devices";
  };
  const scope = p.device === "all" ? "" : ` · ${DEVICE_LABEL[p.device]} only`;

  return (
    <div className="devices">
      <section className="grid" aria-label="Page views by device">
        {data.devices.map((d) => (
          <Link
            key={d.device}
            href={hrefFor(p.device === d.device ? "all" : d.device)}
            className="card card-link"
            aria-current={p.device === d.device ? "true" : undefined}
          >
            <div className="stat-label">{DEVICE_LABEL[d.device]}</div>
            <div className="stat-value">{formatPercent(d.share)}</div>
            <div className="stat-sub">
              {formatCount(d.views)} page views · {formatCount(d.visits)} visits
            </div>
            <div className="split-bar" role="img" aria-label={`${formatPercent(d.share)} of page views`}>
              <span className={`share-fill tone-${DEVICE_TONE[d.device]}`} style={{ width: formatPercent(d.share) }} />
            </div>
          </Link>
        ))}
        {!data.devices.length ? <p className="empty">No page views in this time range. They come from the browser script.</p> : null}
      </section>

      {data.trend.series.length ? (
        <section className="card section">
          <h2>
            Page views by device <span className="muted">{formatCount(data.totals.views)} in total</span>
          </h2>
          <TimeSeries
            times={data.trend.times}
            stepMs={data.trend.stepMs}
            label="Page views by device over time"
            mode="stacked-bars"
            series={data.trend.series.map((s) => ({
              ...s,
              tone: DEVICE_TONE[(Object.keys(DEVICE_LABEL) as DeviceKey[]).find((k) => DEVICE_LABEL[k] === s.name) ?? "unknown"],
            }))}
          />
        </section>
      ) : null}

      <section className="card section">
        <h2>
          Performance by device <span className="muted">p75 over the selected range</span>
          {data.devices.length ? <CsvButton name="devices" /> : null}
        </h2>
        {data.devices.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Device</th>
                  <th className="num">Page views</th>
                  <th className="num" title="Full page loads that started a visit (not reloads or back/forward)">
                    Visits
                  </th>
                  <th className="num" title="Full page load time, p75">
                    Load time
                  </th>
                  {VITAL_NAMES.map((name) => (
                    <th key={name} className={`num${name === "LCP" || name === "INP" ? "" : " hide-narrow"}`}>
                      {name}
                    </th>
                  ))}
                  <th className="num">Errors</th>
                </tr>
              </thead>
              <tbody>
                {data.devices.map((d) => (
                  <tr key={d.device}>
                    <td>
                      {d.device === "unknown" ? (
                        DEVICE_LABEL[d.device]
                      ) : (
                        <Link href={hrefFor(d.device)} className="issue-title">
                          {DEVICE_LABEL[d.device]}
                        </Link>
                      )}
                    </td>
                    <td className="num">{formatCount(d.views)}</td>
                    <td className="num">{formatCount(d.visits)}</td>
                    <td className="num">{formatMs(d.load)}</td>
                    {VITAL_NAMES.map((name) => (
                      <td key={name} className={`num${name === "LCP" || name === "INP" ? "" : " hide-narrow"}`}>
                        <VitalValue name={name} value={d.vitals[name]} />
                      </td>
                    ))}
                    <td className="num">{formatCount(d.errors)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="empty">No data in this time range.</p>
        )}
      </section>

      <div className="two-col">
        <GroupTable title={`Browsers${scope}`} rows={data.browsers} empty="No browser data in this time range." />
        <section className="card">
          <h2>
            Browser versions{scope} <span className="muted">page views</span>
          </h2>
          <BarGauge rows={data.browserVersions.map((r) => ({ label: r.name, value: r.views }))} empty="No browser data in this time range." />
        </section>
        <GroupTable title={`Operating systems${scope}`} rows={data.os} empty="No operating system data in this time range." />
        <section className="card">
          <h2 title="Major version where the browser reports it; Windows 10 and 11 report the same">
            OS versions{scope} <span className="muted">page views</span>
          </h2>
          <BarGauge rows={data.osVersions.map((r) => ({ label: r.name, value: r.views }))} tone="3" empty="No operating system data in this time range." />
        </section>
      </div>
    </div>
  );
}

function GroupTable({ title, rows, empty }: { title: string; rows: GroupRow[]; empty: string }) {
  return (
    <section className="card">
      <h2>
        {title}
        {rows.length ? <CsvButton name={title} /> : null}
      </h2>
      {rows.length ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th className="num">Page views</th>
                <th className="num">Share</th>
                <th className="num" title="Full page load time, p75">
                  Load time
                </th>
                <th className="num">LCP</th>
                <th className="num">Errors</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.name}>
                  <td className="truncate" title={r.name}>
                    {r.name}
                  </td>
                  <td className="num">{formatCount(r.views)}</td>
                  <td className="num">{formatPercent(r.share)}</td>
                  <td className="num">{formatMs(r.load)}</td>
                  <td className="num">
                    <VitalValue name="LCP" value={r.lcp ?? undefined} />
                  </td>
                  <td className="num">{formatCount(r.errors)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="empty">{empty}</p>
      )}
    </section>
  );
}
