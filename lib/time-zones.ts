// The time zones the dashboard's clock button offers, and searching them by
// city, country, zone id or common abbreviation ("india", "new york", "pst").

import { currentZoneName } from "./time";

const MAX_RESULTS = 50;

// Common zones, shown before searching, with the names people search for.
const COMMON: [zone: string, names: string[]][] = [
  ["UTC", ["UTC", "GMT", "Coordinated Universal Time"]],
  ["Asia/Kolkata", ["India", "IST", "Mumbai", "Delhi", "Bengaluru", "Chennai", "Kolkata"]],
  ["America/New_York", ["US Eastern", "EST", "EDT", "New York"]],
  ["America/Chicago", ["US Central", "CST", "CDT", "Chicago"]],
  ["America/Denver", ["US Mountain", "MST", "MDT", "Denver"]],
  ["America/Los_Angeles", ["US Pacific", "PST", "PDT", "California", "Los Angeles"]],
  ["Europe/London", ["UK", "BST", "London"]],
  ["Europe/Berlin", ["Central Europe", "CET", "CEST", "Germany", "Berlin"]],
  ["Asia/Dubai", ["UAE", "Gulf", "GST", "Dubai"]],
  ["Asia/Singapore", ["Singapore", "SGT"]],
  ["Asia/Tokyo", ["Japan", "JST", "Tokyo"]],
  ["Australia/Sydney", ["Australia Eastern", "AEST", "AEDT", "Sydney"]],
];
const NAMES = new Map(COMMON);

/** `names`: the title, city and common names, lower case, for ranking matches. */
export type Zone = { zone: string; title: string; detail: string; search: string; names: string[]; common: boolean };

function describe(zone: string): Zone {
  const parts = zone.split("/");
  const city = parts.at(-1)!.replace(/_/g, " ");
  const names = NAMES.get(zone);
  const title = names?.[0] ?? city;
  const detail = zone === title ? "" : zone.replace(/_/g, " ");
  return {
    zone,
    title,
    detail,
    search: [zone.replace(/[_/]/g, " "), ...(names ?? [])].join(" ").toLowerCase(),
    names: [title, city, ...(names ?? [])].map((n) => n.toLowerCase()),
    common: Boolean(names),
  };
}

let allZones: Zone[] | null = null;
function zones() {
  if (!allZones) {
    const listed = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
    allZones = [...new Set([...COMMON.map(([z]) => z), ...listed.map(currentZoneName)])].sort().map(describe);
  }
  return allZones;
}

/**
 * Zones matching every word of the query, best first: a name equal to the
 * query ("india"), then common zones with a name starting with it, then any
 * zone whose name starts with it, then the rest.
 */
export function searchZones(query: string, list: Zone[] = zones()) {
  const q = query.toLowerCase().replace(/[_/]/g, " ").trim().replace(/\s+/g, " ");
  if (!q) return COMMON.map(([z]) => list.find((x) => x.zone === z) ?? describe(z));
  const words = q.split(" ");
  const rank = (z: Zone) =>
    z.names.includes(q) ? 0 : z.common && z.names.some((n) => n.startsWith(q)) ? 1 : z.names.some((n) => n.startsWith(q)) ? 2 : 3;
  return list
    .filter((z) => words.every((w) => z.search.includes(w)))
    .map((z) => ({ z, r: rank(z) }))
    .sort((a, b) => a.r - b.r)
    .slice(0, MAX_RESULTS)
    .map(({ z }) => z);
}
