import { TimeSeries, type Tone } from "@/components/charts/TimeSeries";
import { CsvButton } from "@/components/CsvButton";
import { FilterBar } from "@/components/FilterBar";
import { Header, StorageError } from "@/components/ui";
import { VitalValue } from "@/components/vitals";
import { listFilterOptions, NO_FILTER_OPTIONS, type FilterOptions } from "@/lib/db";
import { formatCount, formatMs, formatPercent } from "@/lib/format";
import { countryFlag } from "@/lib/geo";
import { CHANNEL_LABEL, getTraffic, parseTrafficParams, type Channel, type Traffic } from "@/lib/traffic";

export const dynamic = "force-dynamic";
export const metadata = { title: "Traffic" };

const CHANNEL_TONE: Record<Channel, Tone> = { direct: "prev", search: "1", social: "7", email: "4", paid: "2", referral: "3" };

const CHANNEL_HINT: Record<Channel, string> = {
  direct: "Typed address, bookmark or an app that sends no referrer",
  search: "Search engines, and campaigns tagged utm_medium=organic",
  social: "Social sites and apps, and campaigns tagged as social",
  email: "Webmail, and campaigns tagged utm_medium=email or newsletter",
  paid: "Ad clicks (an ad click id, or utm_medium such as cpc or paid)",
  referral: "Links from any other site",
};

export default async function TrafficPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const filters = parseTrafficParams(await searchParams);
  let data: Traffic | null = null;
  let options: FilterOptions = NO_FILTER_OPTIONS;
  let loadError: string | null = null;
  try {
    [data, options] = await Promise.all([getTraffic(filters), listFilterOptions()]);
  } catch (err) {
    console.error("Failed to load traffic:", err);
    loadError = err instanceof Error ? err.message : String(err);
  }

  return (
    <div className="shell">
      <Header current="/traffic" />
      <FilterBar filters={filters} options={options} />
      {data ? <TrafficBody data={data} /> : <StorageError message={loadError} />}
    </div>
  );
}

function TrafficBody({ data }: { data: Traffic }) {
  return (
    <div className="traffic">
      <section className="grid" aria-label="Visits by channel">
        {data.channels.map((c) => (
          <div key={c.channel} className="card" title={CHANNEL_HINT[c.channel]}>
            <div className="stat-label">{CHANNEL_LABEL[c.channel]}</div>
            <div className="stat-value">{formatPercent(c.share)}</div>
            <div className="stat-sub">{formatCount(c.visits)} visits</div>
            <div className="split-bar" role="img" aria-label={`${formatPercent(c.share)} of visits`}>
              <span className={`share-fill tone-${CHANNEL_TONE[c.channel]}`} style={{ width: formatPercent(c.share) }} />
            </div>
          </div>
        ))}
      </section>

      {data.totals.visits ? (
        <section className="card section">
          <h2>
            Visits by channel <span className="muted">{formatCount(data.totals.visits)} in total</span>
          </h2>
          <TimeSeries
            times={data.trend.times}
            stepMs={data.trend.stepMs}
            label="Visits by channel over time"
            mode="stacked-bars"
            series={data.trend.series.map((s) => ({
              ...s,
              tone: CHANNEL_TONE[(Object.keys(CHANNEL_LABEL) as Channel[]).find((k) => CHANNEL_LABEL[k] === s.name) ?? "direct"],
            }))}
          />
        </section>
      ) : (
        <section className="card section">
          <p className="empty">
            No visits in this time range. Visits come from browser script 2.8 and later, which marks the first page view of
            each visit with where it came from. Sites load the script from this monitor, so they pick it up once it is deployed.
          </p>
        </section>
      )}

      <div className="two-col">
        <section className="card">
          <h2>
            Sources <span className="muted">visits</span>
            {data.sources.length ? <CsvButton name="traffic-sources" /> : null}
          </h2>
          {data.sources.length ? (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Source</th>
                    <th>Channel</th>
                    <th className="num">Visits</th>
                    <th className="num">Share</th>
                  </tr>
                </thead>
                <tbody>
                  {data.sources.map((r) => (
                    <tr key={`${r.channel}|${r.source}`}>
                      <td className="truncate" title={r.source || undefined}>
                        {r.source || <span className="muted">No referrer</span>}
                      </td>
                      <td>{CHANNEL_LABEL[r.channel]}</td>
                      <td className="num">{formatCount(r.visits)}</td>
                      <td className="num">{formatPercent(r.share)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="empty">No visits in this time range.</p>
          )}
        </section>

        <section className="card">
          <h2>
            Landing pages <span className="muted">where visits start</span>
            {data.landingPages.length ? <CsvButton name="landing-pages" /> : null}
          </h2>
          {data.landingPages.length ? (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Page</th>
                    <th className="num">Visits</th>
                    <th className="num">Share</th>
                  </tr>
                </thead>
                <tbody>
                  {data.landingPages.map((r) => (
                    <tr key={r.route}>
                      <td className="truncate" title={r.route}>
                        {r.route}
                      </td>
                      <td className="num">{formatCount(r.visits)}</td>
                      <td className="num">{formatPercent(r.share)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="empty">No visits in this time range.</p>
          )}
        </section>
      </div>

      {data.campaigns.length ? (
        <section className="card section">
          <h2 title="From the utm_campaign, utm_source and utm_medium tags in the landing page's address">
            Campaigns <span className="muted">visits</span>
            <CsvButton name="campaigns" />
          </h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Campaign</th>
                  <th>Source</th>
                  <th>Medium</th>
                  <th className="num">Visits</th>
                </tr>
              </thead>
              <tbody>
                {data.campaigns.map((r) => (
                  <tr key={`${r.campaign}|${r.source}|${r.medium}`}>
                    <td className="truncate" title={r.campaign}>
                      {r.campaign}
                    </td>
                    <td className="truncate">{r.source || "—"}</td>
                    <td>{r.medium || "—"}</td>
                    <td className="num">{formatCount(r.visits)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      <section className="card section">
        <h2 title="From the country the hosting platform reports for each request; IP addresses are not stored">
          Countries <span className="muted">{formatCount(data.totals.countries)} · p75 over the selected range</span>
          {data.countries.length ? <CsvButton name="countries" /> : null}
        </h2>
        {data.countries.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Country</th>
                  <th className="num">Visits</th>
                  <th className="num">Page views</th>
                  <th className="num hide-narrow">Share</th>
                  <th className="num" title="Full page load time, p75">
                    Load time
                  </th>
                  <th className="num">LCP</th>
                  <th className="num">Errors</th>
                </tr>
              </thead>
              <tbody>
                {data.countries.map((r) => (
                  <tr key={r.country ?? "unknown"}>
                    <td className="truncate" title={r.country ?? "Sent without a country: recorded before countries were, or a platform that does not report one"}>
                      {r.country ? (
                        <>
                          <span aria-hidden="true">{countryFlag(r.country)}</span> {r.name}
                        </>
                      ) : (
                        <span className="muted">{r.name}</span>
                      )}
                    </td>
                    <td className="num">{formatCount(r.visits)}</td>
                    <td className="num">{formatCount(r.views)}</td>
                    <td className="num hide-narrow">{formatPercent(r.share)}</td>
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
          <p className="empty">No page views in this time range.</p>
        )}
      </section>
    </div>
  );
}
