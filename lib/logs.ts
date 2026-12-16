import type { Filter } from "mongodb";
import { getStore } from "./db";
import { bucketStart, fillBuckets, firstParam, matchFilters, parseFilters, type Filters } from "./filters";
import type { LogDoc, LogLevel, Source } from "./types";

// Log lines from the site's server (log helper, console.warn/error) and the
// browser (console.error), newest first.

export const PAGE_SIZE = 100;

// "warn" means warnings and errors.
const LEVELS = { all: "All", warn: "Warnings and errors", error: "Errors" } as const;
export type LevelFilter = keyof typeof LEVELS;
export const LEVEL_OPTIONS = Object.entries(LEVELS) as [LevelFilter, string][];

const SOURCES = { all: "All", server: "Server", browser: "Browser" } as const;
export type SourceFilter = keyof typeof SOURCES;
export const SOURCE_OPTIONS = Object.entries(SOURCES) as [SourceFilter, string][];

type SearchParams = Record<string, string | string[] | undefined>;

export type LogListParams = {
  filters: Filters;
  q: string;
  level: LevelFilter;
  source: SourceFilter;
  page: number;
};

export function parseLogParams(params: SearchParams): LogListParams {
  const level = firstParam(params.level);
  const source = firstParam(params.source);
  const page = Number(firstParam(params.page));
  return {
    filters: parseFilters(params),
    q: (firstParam(params.q) ?? "").trim().slice(0, 200),
    level: level && level in LEVELS ? (level as LevelFilter) : "all",
    source: source && source in SOURCES ? (source as SourceFilter) : "all",
    page: Number.isInteger(page) && page > 0 ? page : 1,
  };
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const LEVEL_MATCH: Record<LevelFilter, LogLevel[] | null> = {
  all: null,
  warn: ["warn", "error"],
  error: ["error"],
};

// A substring search rather than a text index: it finds parts of ids and
// paths, and on the free Atlas tier a text index would take space from data.
// The time range keeps the scan small.
export async function listLogs(p: LogListParams) {
  const s = await getStore();
  const levels = LEVEL_MATCH[p.level];
  const query: Filter<LogDoc> = {
    ...matchFilters(p.filters),
    ...(levels ? { level: { $in: levels } } : {}),
    ...(p.source !== "all" ? { source: p.source as Source } : {}),
    ...(p.q ? { message: { $regex: escapeRegex(p.q), $options: "i" } } : {}),
  };
  const [total, logs, chart] = await Promise.all([
    s.logs.countDocuments(query),
    s.logs
      .find(query)
      .sort({ ts: -1 })
      .skip((p.page - 1) * PAGE_SIZE)
      .limit(PAGE_SIZE)
      .toArray(),
    s.logs
      .aggregate<{ _id: Date; count: number }>([{ $match: query }, { $group: { _id: bucketStart(p.filters), count: { $sum: 1 } } }])
      .toArray(),
  ]);
  return {
    total,
    logs: logs.map(({ _id, ...l }) => ({ ...l, id: _id.toHexString() })),
    chart: fillBuckets(p.filters, chart),
  };
}

export type LogList = Awaited<ReturnType<typeof listLogs>>;
