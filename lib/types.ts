import type { ObjectId } from "mongodb";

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
  traceId?: string;
};

export type EventType = "vital" | "pageview" | "longtask" | "network" | "resource" | "pageload";

/** The visitor's device, browser, OS and country, on browser page views, page loads and vitals. */
export type ClientFields = {
  device?: Device;
  /** Browser family, e.g. "Chrome"; its major version is `browserVersion`. */
  browser?: string;
  browserVersion?: string;
  os?: string;
  osVersion?: string;
  /** Two-letter country code (ISO 3166-1), from the hosting platform's request header. */
  country?: string;
};

export const DEVICES = ["mobile", "tablet", "desktop"] as const;
export type Device = (typeof DEVICES)[number];

export type EventDoc = Base & ClientFields & {
  type: EventType;
  /** Vital name (LCP, CLS, …), network target, slow file path, or the clicked element ("button#checkout"). */
  name?: string;
  /** Vital value; for a slow file, its size in bytes. */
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
  device?: Device;
  country?: string;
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
  /** Release of the occurrence that created the issue, for release health. */
  firstRelease?: string;
  /** Server time the issue was created and last reopened, for alerts (browser clocks can be off). */
  createdAt?: Date;
  reopenedAt?: Date;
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

// Alerts (docs/toolkit T6)

export type AlertKind =
  | "new_issue"
  | "reopened_issue"
  | "error_spike"
  | "vital_regression"
  | "upstream_failing"
  | "bad_release"
  | "action_failing"
  | "event_absent";

export type AlertRuleDoc = {
  name: string;
  kind: AlertKind;
  enabled: boolean;
  /** "all" or one environment. */
  env: string;
  /** Issues and error spikes: "all", "browser" or "server". */
  source: "all" | Source;
  channelIds: ObjectId[];
  /** Minimum time between two alerts for the same rule and subject. */
  cooldownMinutes: number;
  params: {
    windowMinutes?: number;
    minCount?: number;
    factor?: number;
    vital?: string;
    threshold?: number;
    minSamples?: number;
    failurePercent?: number;
    minCalls?: number;
    callName?: string;
    /** Bad release: page views (or server requests) needed before judging a release. Named before sessions were removed. */
    minSessions?: number;
    /** Bad release: the error rate must also be at least this share, in percent. */
    minRatePercent?: number;
    /** Bad release: new issues that alone make a release bad; 0 = off. */
    minNewIssues?: number;
    /** Bad release: only releases that went live within this many hours. */
    windowHours?: number;
    /** Action failing: one server action by name; empty = every action. */
    actionName?: string;
    /** Event missing: the business event that must keep arriving, e.g. order_placed. */
    eventName?: string;
  };
  createdAt: Date;
  updatedAt: Date;
  lastFiredAt?: Date;
};

export type AlertChannelType = "slack" | "webhook" | "email";

export type AlertChannelDoc = {
  name: string;
  type: AlertChannelType;
  /** Slack incoming webhook or webhook URL. */
  url?: string;
  /** Webhooks: signs the body (X-Web-Monitor-Signature). */
  secret?: string;
  emails?: string[];
  createdAt: Date;
  updatedAt: Date;
  lastDelivery?: { ok: boolean; at: Date; error?: string };
};

export type AlertDelivery = { channelId: ObjectId; name: string; type: AlertChannelType; ok: boolean; error?: string };

export type AlertEventDoc = {
  ruleId?: ObjectId;
  ruleName: string;
  kind: AlertKind | "test";
  key: string;
  title: string;
  lines: string[];
  /** Dashboard path, e.g. /issues/<id>. */
  path?: string;
  firedAt: Date;
  deliveries: AlertDelivery[];
};

/**
 * One release of one app in one environment. Created when data from the
 * release first arrives (firstSeenAt) or when a pipeline reports the deploy
 * (reportedAt, with commit details), whichever comes first.
 */
export type DeployDoc = {
  app: string;
  env: string;
  release: string;
  /** Server time the first item carrying this release arrived: when it went live for real traffic. */
  firstSeenAt?: Date;
  /** When a pipeline reported the deploy (POST /api/deploys, scripts/mark-deploy.mjs). */
  reportedAt?: Date;
  commit?: string;
  branch?: string;
  /** Link to the commit, pull request or pipeline run. */
  url?: string;
  deployedBy?: string;
  /** Where it was deployed from, e.g. "amplify", "github-actions", "ec2". */
  provider?: string;
  notes?: string;
  createdAt: Date;
};

/** A page open on the site now: one document per page load, refreshed by the script's minute ping. */
export type PresenceDoc = {
  _id: string;
  app: string;
  env: string;
  /** Page of the latest item. */
  route?: string;
  lastSeen: Date;
};

/** Who changed what in the dashboard (docs/toolkit: activity log). */
export type AuditDoc = {
  at: Date;
  actor: { name: string; role: "admin" | "viewer" };
  /** e.g. "issue.resolved", "rule.updated", "channel.deleted", "session.signed_in". */
  action: string;
  target?: { type: "issue" | "rule" | "channel"; id?: string; label?: string };
  /** A short summary of the change, e.g. "LCP p75 over 4 s → LCP p75 over 3 s". */
  detail?: string;
};

/** Run lock and last run ("run"), and last alert per rule and subject ("<ruleId>:<key>"). */
export type AlertStateDoc = { _id: string; lockedUntil?: Date; lastRunAt?: Date; lastFiredAt?: Date };

/** Server metrics kept as rollups (lib/rollups.ts). */
export type RollupKind = "route" | "action" | "event" | "health";

/**
 * One rollup bucket: counts, sums and histograms for one kind, bucket size,
 * time bucket, app, environment and name. Fields beyond the common ones
 * depend on the kind (see lib/rollups.ts updateFor). Expires at `expireAt`.
 */
export type RollupDoc = {
  _id: string;
  kind: RollupKind;
  gran: "5m" | "1h" | "1d";
  t: Date;
  app: string;
  env: string;
  name: string;
  variant?: string;
  n: number;
  expireAt: Date;
  [field: string]: unknown;
};

/** One server health sample, kept raw for a week (per-instance charts, leak checks). */
export type HealthSampleDoc = {
  ts: Date;
  app: string;
  env: string;
  /** Random id of the server instance (process). */
  inst: string;
  start: Date;
  cold: boolean;
  up: number;
  rss: number;
  heap?: number;
  heapTotal?: number;
  eld50?: number;
  eld99?: number;
  eldMax?: number;
  /** Share of the machine's CPU since the previous sample (0–1). */
  cpu?: number;
  /** The package's own drop counts since the previous sample, by reason. */
  drop?: Record<string, number>;
  queued?: number;
  sendMs?: number;
  bytes?: number;
  sampleRate?: number;
};

/** A name seen for a limit scope (routes, actions, events, reasons, properties, values); `prefix` is "app|env". */
export type CatalogDoc = { _id: string; prefix: string; scope: string; v: string; lastSeen: Date };

/**
 * A batch id claimed before its writes ("pending") and marked "done" after,
 * so a retried batch is applied once even when the retry arrives while the
 * first copy is still being written.
 */
export type IngestBatchDoc = { _id: string; at: Date; state: "pending" | "done" };
