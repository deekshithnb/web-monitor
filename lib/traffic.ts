import { getStore } from "./db";
import type { VitalCell } from "./devices";
import { matchFilters, parseFilters, type Filters } from "./filters";
import { countryName } from "./geo";
import { rate } from "./overview";
import { timeline, type Series } from "./timeline";

// The Traffic page: where visits come from (channels, sources, campaigns),
// the pages they land on, and visitors' countries with how fast the site is
// for each. A visit is a page view the browser script marks as the first of
// a page load (script 2.8+), with its referrer and campaign tags; moves
// within the site, such as a reload or a link from another of its pages,
// are not visits. Channels are worked out here, when the page is read, so
// the rules can change without touching stored data.

const TOP_SOURCES = 20;
const TOP_PAGES = 10;
const TOP_COUNTRIES = 15;

type SearchParams = Record<string, string | string[] | undefined>;

export const CHANNELS = ["direct", "search", "social", "email", "paid", "referral"] as const;
export type Channel = (typeof CHANNELS)[number];

export const CHANNEL_LABEL: Record<Channel, string> = {
  direct: "Direct",
  search: "Search",
  social: "Social",
  email: "Email",
  paid: "Paid",
  referral: "Other sites",
};

export const parseTrafficParams = (params: SearchParams) => parseFilters(params);

// Sites by name, matched as a whole label in a host ("www.google.co.in",
// "l.facebook.com") or a bare utm_source ("facebook").
const SEARCH = /(^|\.)(google|bing|duckduckgo|yahoo|yandex|baidu|ecosia|naver|seznam|qwant|startpage|search\.brave)(\.|$)/;
const SOCIAL =
  /(^|\.)(facebook|fb|instagram|twitter|linkedin|lnkd|reddit|pinterest|youtube|youtu|tiktok|whatsapp|telegram|snapchat|threads|quora|discord|tumblr|vk)(\.|$)|^(t\.co|x\.com|t\.me|wa\.me)$/;
const EMAIL_HOST = /^(mail|webmail|outlook)\./;
const PAID_MEDIUM = /^(cpc|ppc|cpm|cpv|paid.*|display|banner|retargeting|remarketing)$/;
const EMAIL_MEDIUM = /^(e-?mail|newsletter)$/;
const SOCIAL_MEDIUM = /^(social|social[-_ ]?media|social[-_ ]?network|sm)$/;

/** The source's name as shown: the utm_source tag, or the referring site without "www.", "m." or "l.". */
export function sourceName(refHost: string, utmSource?: string | null) {
  if (utmSource) return utmSource.trim().toLowerCase();
  return refHost ? refHost.replace(/^(m|l|lm|out|mobile)\./, "") : "";
}

/**
 * The channel of a visit. Campaign tags win over the referrer: a paid or
 * email medium decides it, then an ad click id, then the site the visit
 * came from (or the utm_source naming one).
 */
export function classifyVisit(v: { ref: string; utmSource?: string | null; utmMedium?: string | null; paid?: boolean | null }): Channel {
  const medium = v.utmMedium?.trim().toLowerCase() ?? "";
  if (PAID_MEDIUM.test(medium) || v.paid) return "paid";
  if (EMAIL_MEDIUM.test(medium)) return "email";
  if (SOCIAL_MEDIUM.test(medium)) return "social";
  if (medium === "organic") return "search";
  const site = sourceName(v.ref, v.utmSource);
  if (!site) return "direct";
  if (EMAIL_HOST.test(site) || EMAIL_MEDIUM.test(site)) return "email";
  if (SEARCH.test(site)) return "search";
  if (SOCIAL.test(site)) return "social";
  return "referral";
}

// The referring site's host, lower case without "www."; "" when there is none.
const captured = (input: unknown, regex: string) => ({
  $toLower: { $ifNull: [{ $arrayElemAt: [{ $getField: { field: "captures", input: { $regexFind: { input, regex, options: "i" } } } }, 0] }, ""] },
});
const REF_HOST = captured("$data.referrer", "^[a-z][a-z0-9+.-]*://(?:www\\.)?([^/:?#]+)");
const SITE_HOST = captured("$host", "^(?:www\\.)?([^:/]+)");

const p75Of = (input: unknown) => ({ $percentile: { input, p: [0.75], method: "approximate" } });
const firstValue = (v: unknown) => (Array.isArray(v) && typeof v[0] === "number" ? v[0] : null);

type VisitKey = { ref: string; us?: string; um?: string; uc?: string; paid?: boolean };

export type ChannelRow = { channel: Channel; visits: number; share: number };
export type SourceRow = { source: string; channel: Channel; visits: number; share: number };
export type CampaignRow = { campaign: string; source: string; medium: string; visits: number };
export type LandingRow = { route: string; visits: number; share: number };
/** `country` is null for page views without one (before country was recorded, or a platform that does not send it). */
export type CountryRow = { country: string | null; name: string; visits: number; views: number; share: number; load: number | null; lcp: VitalCell | null; errors: number };

export type Traffic = Awaited<ReturnType<typeof getTraffic>>;

export async function getTraffic(filters: Filters) {
  const s = await getStore();
  const match = matchFilters(filters);
  const { step, times, bucket, series } = timeline(filters);

  type ByCountry = { _id: string | null; n: number; p75?: number[] };
  const [visitFacets, viewRows, loadRows, lcpRows, errorRows] = await Promise.all([
    s.events
      .aggregate<{
        sources: { _id: VisitKey & { uc?: string }; n: number }[];
        pages: { _id: string | null; n: number }[];
        countries: { _id: string | null; n: number }[];
        trend: { _id: VisitKey & { t: number }; n: number }[];
      }>([
        { $match: { ...match, type: "pageview", "data.landing": true } },
        {
          $project: {
            ts: 1,
            route: 1,
            country: 1,
            us: "$data.utm.source",
            um: "$data.utm.medium",
            uc: "$data.utm.campaign",
            paid: "$data.paid",
            ref: REF_HOST,
            site: SITE_HOST,
          },
        },
        // A page load referred by the site itself (a reload, a plain link between its pages) is not a new visit.
        { $match: { $expr: { $or: [{ $eq: ["$ref", ""] }, { $ne: ["$ref", "$site"] }, { $eq: [{ $type: "$us" }, "string"] }] } } },
        {
          $facet: {
            sources: [{ $group: { _id: { ref: "$ref", us: "$us", um: "$um", uc: "$uc", paid: "$paid" }, n: { $sum: 1 } } }],
            pages: [{ $group: { _id: "$route", n: { $sum: 1 } } }, { $sort: { n: -1, _id: 1 } }, { $limit: TOP_PAGES }],
            countries: [{ $group: { _id: "$country", n: { $sum: 1 } } }],
            trend: [{ $group: { _id: { t: bucket, ref: "$ref", us: "$us", um: "$um", paid: "$paid" }, n: { $sum: 1 } } }],
          },
        },
      ])
      .toArray(),
    s.events.aggregate<ByCountry>([{ $match: { ...match, type: "pageview" } }, { $group: { _id: "$country", n: { $sum: 1 } } }]).toArray(),
    s.events
      .aggregate<ByCountry>([{ $match: { ...match, type: "pageload" } }, { $group: { _id: "$country", n: { $sum: 1 }, p75: p75Of("$durationMs") } }])
      .toArray(),
    s.events
      .aggregate<ByCountry>([{ $match: { ...match, type: "vital", name: "LCP" } }, { $group: { _id: "$country", n: { $sum: 1 }, p75: p75Of("$value") } }])
      .toArray(),
    s.errors.aggregate<ByCountry>([{ $match: { ...match, source: "browser" } }, { $group: { _id: "$country", n: { $sum: 1 } } }]).toArray(),
  ]);
  const visits = visitFacets[0] ?? { sources: [], pages: [], countries: [], trend: [] };
  const total = visits.sources.reduce((a, r) => a + r.n, 0);
  const shareOf = (n: number) => (total ? n / total : 0);
  const channelOf = (k: VisitKey) => classifyVisit({ ref: k.ref, utmSource: k.us, utmMedium: k.um, paid: k.paid });

  // Channels and sources
  const byChannel = new Map<Channel, number>();
  const bySource = new Map<string, SourceRow>();
  const byCampaign = new Map<string, CampaignRow>();
  for (const { _id: k, n } of visits.sources) {
    const channel = channelOf(k);
    byChannel.set(channel, (byChannel.get(channel) ?? 0) + n);
    const source = sourceName(k.ref, k.us);
    const key = `${channel}|${source}`;
    const row = bySource.get(key) ?? { source, channel, visits: 0, share: 0 };
    row.visits += n;
    bySource.set(key, row);
    if (k.uc) {
      const medium = k.um?.trim().toLowerCase() ?? "";
      const ckey = `${k.uc}|${source}|${medium}`;
      const c = byCampaign.get(ckey) ?? { campaign: k.uc, source, medium, visits: 0 };
      c.visits += n;
      byCampaign.set(ckey, c);
    }
  }
  // Ties are listed by name, so the order does not change between loads.
  const byVisits = <T extends { visits: number; source: string; channel?: string; campaign?: string }>(a: T, b: T) =>
    b.visits - a.visits || a.source.localeCompare(b.source) || (a.channel ?? a.campaign ?? "").localeCompare(b.channel ?? b.campaign ?? "");

  // Countries: page views decide the order; visitors without a country are listed last.
  const countryKeys = new Set([...viewRows, ...visits.countries].map((r) => r._id ?? null));
  const allViews = viewRows.reduce((a, r) => a + r.n, 0);
  const find = (rows: ByCountry[], c: string | null) => rows.find((r) => (r._id ?? null) === c);
  const countries: CountryRow[] = [...countryKeys].map((country) => {
    const lcp = find(lcpRows, country);
    const lcpValue = firstValue(lcp?.p75);
    const views = find(viewRows, country)?.n ?? 0;
    return {
      country,
      name: country ? countryName(country) : "Unknown",
      visits: find(visits.countries, country)?.n ?? 0,
      views,
      share: allViews ? views / allViews : 0,
      load: firstValue(find(loadRows, country)?.p75),
      lcp: lcpValue === null ? null : { p75: lcpValue, samples: lcp!.n, rating: rate("LCP", lcpValue) },
      errors: find(errorRows, country)?.n ?? 0,
    };
  });
  const known = countries.filter((c) => c.country).sort((a, b) => b.views - a.views || b.visits - a.visits || a.name.localeCompare(b.name));
  const unknown = countries.find((c) => !c.country);

  // Visits per channel over time
  const trend = new Map<Channel, { t: number; v: number }[]>();
  for (const { _id: k, n } of visits.trend) {
    const channel = channelOf(k);
    const rows = trend.get(channel) ?? [];
    const at = rows.find((r) => r.t === k.t);
    if (at) at.v += n;
    else rows.push({ t: k.t, v: n });
    trend.set(channel, rows);
  }

  return {
    totals: { visits: total, views: allViews, countries: known.length },
    channels: CHANNELS.map((channel): ChannelRow => ({ channel, visits: byChannel.get(channel) ?? 0, share: shareOf(byChannel.get(channel) ?? 0) })),
    sources: [...bySource.values()]
      .sort(byVisits)
      .slice(0, TOP_SOURCES)
      .map((r) => ({ ...r, share: shareOf(r.visits) })),
    campaigns: [...byCampaign.values()].sort(byVisits).slice(0, TOP_SOURCES),
    landingPages: visits.pages.map((p): LandingRow => ({ route: p._id ?? "/", visits: p.n, share: shareOf(p.n) })),
    countries: [...known.slice(0, TOP_COUNTRIES), ...(unknown && (unknown.views || unknown.visits || unknown.errors) ? [unknown] : [])],
    trend: {
      times,
      stepMs: step,
      series: CHANNELS.filter((c) => trend.has(c)).map((c): Series => series(CHANNEL_LABEL[c], trend.get(c)!)),
    },
  };
}
