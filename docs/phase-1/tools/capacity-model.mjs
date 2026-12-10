// Capacity model for docs/phase-1/capacity-and-volume-baseline.md.
// All inputs are HYPOTHETICAL planning assumptions (see the document), not
// measured traffic. Run: node docs/phase-1/tools/capacity-model.mjs
const SCENARIOS = {
  small:      { dau: 1_000,     sessionsPerUser: 1.3, pagesPerSession: 4, apiPerPage: 5 },
  medium:     { dau: 20_000,    sessionsPerUser: 1.4, pagesPerSession: 5, apiPerPage: 8 },
  large:      { dau: 200_000,   sessionsPerUser: 1.5, pagesPerSession: 6, apiPerPage: 10 },
  enterprise: { dau: 2_000_000, sessionsPerUser: 1.5, pagesPerSession: 7, apiPerPage: 12 },
};

// Non-network events per page view: 5 vitals + pageview + longtask summary +
// resource summary + 1 custom event + 0.05 errors.
const FIXED_EVENTS_PER_PAGE = 5 + 1 + 1 + 1 + 1 + 0.05;
const AVG_EVENT_BYTES = 450;          // uncompressed JSON on the wire, incl. envelope
const STORED_COMPRESSION = 8;         // columnar store (to be validated in Phase 2)
const PEAK_HOUR_SHARE = 0.10;         // share of daily traffic in the busiest hour
const BURST_FACTOR = 3;               // minute-level spikes inside the peak hour
const RETRY_OVERHEAD = 1.02;          // duplicates/retries before dedup
const EVENTS_PER_BATCH = 8;           // SDK batch size on average
const HEADROOM = 3;                   // planning headroom
const RAW_RETENTION_DAYS = 14;

const fmt = (n, d = 0) => n.toLocaleString("en-US", { maximumFractionDigits: d });
const gb = (b) => b / 1e9;

console.log("| Scenario | Sessions/day | Page views/day | Events/page | Events/day | Avg EPS | Peak EPS | Design EPS (×3) | Design ingest req/s | Raw JSON GB/day | Stored GB/day | Stored GB @14d raw | Stored GB/month |");
console.log("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
for (const [name, s] of Object.entries(SCENARIOS)) {
  const sessions = s.dau * s.sessionsPerUser;
  const pageViews = sessions * s.pagesPerSession;
  const eventsPerPage = FIXED_EVENTS_PER_PAGE + s.apiPerPage;
  const eventsDay = pageViews * eventsPerPage * RETRY_OVERHEAD;
  const avgEps = eventsDay / 86_400;
  const peakEps = (eventsDay * PEAK_HOUR_SHARE / 3_600) * BURST_FACTOR;
  const designEps = peakEps * HEADROOM;
  const designRps = designEps / EVENTS_PER_BATCH;
  const rawDay = eventsDay * AVG_EVENT_BYTES;
  const storedDay = rawDay / STORED_COMPRESSION;
  console.log(`| ${name} | ${fmt(sessions)} | ${fmt(pageViews)} | ${fmt(eventsPerPage, 2)} | ${fmt(eventsDay)} | ${fmt(avgEps, 1)} | ${fmt(peakEps, 1)} | ${fmt(designEps)} | ${fmt(designRps)} | ${fmt(gb(rawDay), 2)} | ${fmt(gb(storedDay), 3)} | ${fmt(gb(storedDay) * RAW_RETENTION_DAYS, 2)} | ${fmt(gb(storedDay) * 30, 2)} |`);
}
