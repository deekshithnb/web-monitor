import type { Filter } from "mongodb";
import { getStore } from "./db";
import { deployMarkers } from "./deploys";
import { firstParam, matchFilters, parseFilters, type Filters } from "./filters";
import { timeline } from "./timeline";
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

const LEVEL_NAMES: Record<LogLevel, string> = { error: "Errors", warn: "Warnings", info: "Info", debug: "Debug" };

/** Chart series for the level filter, most severe first (stacked from the bottom). */
const levelsShown = (level: LevelFilter): LogLevel[] => LEVEL_MATCH[level] ?? ["error", "warn", "info", "debug"];

// A substring search rather than a text index: it finds parts of ids and
// paths, and a text index would take storage space from the data.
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
  const t = timeline(p.filters);
  const [total, logs, chartRows, markers] = await Promise.all([
    s.logs.countDocuments(query),
    s.logs
      .find(query)
      .sort({ ts: -1 })
      .skip((p.page - 1) * PAGE_SIZE)
      .limit(PAGE_SIZE)
      .toArray(),
    // Lines per bucket and level, with the same filters as the list.
    s.logs
      .aggregate<{ _id: { t: number; level: LogLevel }; n: number }>([
        { $match: query },
        { $group: { _id: { t: t.bucket, level: "$level" }, n: { $sum: 1 } } },
      ])
      .toArray(),
    deployMarkers(p.filters),
  ]);
  const chartLevels = levelsShown(p.level);
  return {
    total,
    logs: logs.map(({ _id, ...l }) => ({ ...l, id: _id.toHexString() })),
    chart: {
      times: t.times,
      stepMs: t.step,
      markers,
      series: chartLevels.map((level) => ({
        level,
        ...t.series(
          LEVEL_NAMES[level],
          chartRows.filter((r) => r._id.level === level).map((r) => ({ t: r._id.t, v: r.n })),
        ),
      })),
    },
  };
}

export type LogList = Awaited<ReturnType<typeof listLogs>>;
