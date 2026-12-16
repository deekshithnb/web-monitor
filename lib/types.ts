// Documents stored in MongoDB (see docs/lean-v1/README.md §4). `ts` is a Date
// so the TTL index can delete old documents and range queries can use it.

export type Source = "browser" | "server";

type Base = {
  app: string;
  env: string;
  release?: string;
  source: Source;
  ts: Date;
  route?: string;
  host?: string;
  sessionId?: string;
  traceId?: string;
};

export type EventType = "vital" | "pageview" | "longtask" | "network" | "click";

export type EventDoc = Base & {
  type: EventType;
  /** Vital name (LCP, CLS, …), network target, or the clicked element ("button#checkout"). */
  name?: string;
  value?: number;
  rating?: string;
  status?: number;
  durationMs?: number;
  ok?: boolean;
  data?: Record<string, unknown>;
};

export type ErrorDoc = Base & {
  fingerprint: string;
  name?: string;
  message: string;
  stack?: string;
  kind?: string;
  /** Browser family and major version, e.g. "Chrome 131". */
  browser?: string;
  os?: string;
  data?: Record<string, unknown>;
};

export type IssueStatus = "open" | "resolved" | "ignored";

export type IssueDoc = {
  app: string;
  env: string;
  fingerprint: string;
  title: string;
  source: Source;
  status: IssueStatus;
  count: number;
  firstSeen: Date;
  lastSeen: Date;
  lastRelease?: string;
  lastRoute?: string;
  /** Set while resolved; a later occurrence reopens the issue. */
  resolvedAt?: Date;
};

export type SpanDoc = Base & {
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: string;
  durationMs: number;
  ok: boolean;
  httpStatus?: number;
  /** A call to another service (Magento, an API, …), shown under upstream calls. */
  upstream?: boolean;
  attrs?: Record<string, unknown>;
};

export type LogLevel = "debug" | "info" | "warn" | "error";

export type LogDoc = Base & {
  level: LogLevel;
  message: string;
  spanId?: string;
  attrs?: Record<string, unknown>;
};

export type SourceMapDoc = {
  app: string;
  release: string;
  /** URL path of the script the map belongs to, e.g. "/_next/static/chunks/a1b2.js". */
  path: string;
  /** Where the gzipped map is kept: a GridFS file name, or an S3 object key. */
  storage: "mongodb" | "s3";
  objectKey: string;
  /** Gzipped size, as stored. */
  bytes: number;
  rawBytes: number;
  uploadedAt: Date;
};
