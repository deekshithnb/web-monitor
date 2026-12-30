import { MongoClient, MongoServerError, type Collection, type Db } from "mongodb";
import type {
  AlertChannelDoc,
  AlertEventDoc,
  AlertRuleDoc,
  AlertStateDoc,
  AuditDoc,
  CatalogDoc,
  DeployDoc,
  HealthSampleDoc,
  IngestBatchDoc,
  RollupDoc,
  PresenceDoc,
  ErrorDoc,
  EventDoc,
  IssueDoc,
  LogDoc,
  SourceMapDoc,
  SpanDoc,
} from "./types";
import type { IngestStatusDoc } from "./ingest-status";

export type Store = {
  client: MongoClient;
  db: Db;
  events: Collection<EventDoc>;
  errors: Collection<ErrorDoc>;
  issues: Collection<IssueDoc>;
  spans: Collection<SpanDoc>;
  logs: Collection<LogDoc>;
  sourcemaps: Collection<SourceMapDoc>;
  alertRules: Collection<AlertRuleDoc>;
  alertChannels: Collection<AlertChannelDoc>;
  alertEvents: Collection<AlertEventDoc>;
  alertState: Collection<AlertStateDoc>;
  audit: Collection<AuditDoc>;
  deploys: Collection<DeployDoc>;
  presence: Collection<PresenceDoc>;
  ingestStatus: Collection<IngestStatusDoc>;
  rollups: Collection<RollupDoc>;
  healthSamples: Collection<HealthSampleDoc>;
  catalog: Collection<CatalogDoc>;
  ingestBatches: Collection<IngestBatchDoc>;
};

/** Raw health samples are kept a week; rollups keep the longer history. */
export const HEALTH_SAMPLE_DAYS = 7;
/** Names unused this long leave the limit catalog, freeing room (so bad names from a broken deploy clear within two weeks). */
export const CATALOG_DAYS = 14;

/** Alert history is kept longer than telemetry, to compare incidents. */
export const ALERT_HISTORY_DAYS = 90;

/** The activity log (who changed what) is kept for a year. */
export const AUDIT_DAYS = 365;

const EXPIRING = ["events", "errors", "spans", "logs"] as const;

export const retentionDays = () => Number(process.env.RETENTION_DAYS) || 14;

// One connection per server process, reused across requests and dev reloads.
const cache = globalThis as typeof globalThis & { __webMonitorStore?: Promise<Store> };

export function getStore(): Promise<Store> {
  cache.__webMonitorStore ??= connect().catch((err) => {
    cache.__webMonitorStore = undefined;
    throw err;
  });
  return cache.__webMonitorStore;
}

/** Closes the shared connection; for tests and one-off scripts. */
export async function closeStore() {
  const pending = cache.__webMonitorStore;
  cache.__webMonitorStore = undefined;
  const store = await pending?.catch(() => undefined);
  await store?.client.close();
}

async function connect(): Promise<Store> {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error("MONGODB_URI is not set");
  const client = new MongoClient(uri, {
    appName: "web-monitor",
    maxPoolSize: 10,
    ignoreUndefined: true,
  });
  await client.connect();
  const db = client.db(process.env.MONGODB_DB || "web_monitor");
  const store: Store = {
    client,
    db,
    events: db.collection("events"),
    errors: db.collection("errors"),
    issues: db.collection("issues"),
    spans: db.collection("spans"),
    logs: db.collection("logs"),
    sourcemaps: db.collection("sourcemaps"),
    alertRules: db.collection("alert_rules"),
    alertChannels: db.collection("alert_channels"),
    alertEvents: db.collection("alert_events"),
    alertState: db.collection("alert_state"),
    audit: db.collection("audit_log"),
    deploys: db.collection("deploys"),
    presence: db.collection("presence"),
    ingestStatus: db.collection("ingest_status"),
    rollups: db.collection("rollups"),
    healthSamples: db.collection("health_samples"),
    catalog: db.collection("catalog"),
    ingestBatches: db.collection("ingest_batches"),
  };
  await ensureIndexes(store);
  // In the background: startup must not wait for it.
  void removeSessionData(store);
  return store;
}

export type FilterOptions = { envs: string[]; releases: string[] };

export const NO_FILTER_OPTIONS: FilterOptions = { envs: [], releases: [] };

const MAX_RELEASES = 50;

/**
 * Environments and releases seen in the retention window, for the filter
 * bar. Releases are newest first. Some apps only send server data, so all
 * telemetry collections are read.
 */
export async function listFilterOptions(): Promise<FilterOptions> {
  const s = await getStore();
  const recent = { ts: { $gte: new Date(Date.now() - retentionDays() * 86400_000) } };
  const collections = EXPIRING.map((name) => s.db.collection(name));
  const [envLists, releaseLists] = await Promise.all([
    Promise.all(collections.map((c) => c.distinct("env", recent))),
    Promise.all(
      collections.map((c) =>
        c
          .aggregate<{ _id: string; last: Date }>([
            { $match: { ...recent, release: { $type: "string" } } },
            { $group: { _id: "$release", last: { $max: "$ts" } } },
          ])
          .toArray(),
      ),
    ),
  ]);
  const lastSeen = new Map<string, number>();
  for (const r of releaseLists.flat()) lastSeen.set(r._id, Math.max(lastSeen.get(r._id) ?? 0, r.last.getTime()));
  return {
    envs: [...new Set(envLists.flat())].filter((e): e is string => typeof e === "string").sort(),
    releases: [...lastSeen.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_RELEASES)
      .map(([release]) => release),
  };
}

// Kept to what the dashboard queries need: indexes take storage and slow
// every write a little.
async function ensureIndexes(s: Store) {
  const ttlSeconds = Math.round(retentionDays() * 86400);
  await Promise.all([
    s.events.createIndex({ type: 1, ts: -1 }),
    s.errors.createIndex({ fingerprint: 1, ts: -1 }),
    s.issues.createIndex({ app: 1, env: 1, fingerprint: 1 }, { unique: true }),
    s.issues.createIndex({ status: 1, lastSeen: -1 }),
    s.spans.createIndex({ traceId: 1 }),
    // The Traces list reads request (kind "server") spans by time.
    s.spans.createIndex({ kind: 1, ts: -1 }),
    s.logs.createIndex({ traceId: 1 }),
    // One map per script path and release; lookups also go by path alone.
    s.sourcemaps.createIndex({ app: 1, release: 1, path: 1 }, { unique: true }),
    s.sourcemaps.createIndex({ app: 1, path: 1, uploadedAt: -1 }),
    // Alert checks find issues created or reopened since the last run.
    s.issues.createIndex({ createdAt: 1 }, { partialFilterExpression: { createdAt: { $exists: true } } }),
    s.issues.createIndex({ reopenedAt: 1 }, { partialFilterExpression: { reopenedAt: { $exists: true } } }),
    s.alertEvents.createIndex({ firedAt: 1 }, { expireAfterSeconds: ALERT_HISTORY_DAYS * 86400 }),
    s.audit.createIndex({ at: 1 }, { expireAfterSeconds: AUDIT_DAYS * 86400 }),
    // One document per release; kept a year so release history outlives the telemetry.
    s.deploys.createIndex({ app: 1, env: 1, release: 1 }, { unique: true }),
    s.deploys.createIndex({ createdAt: 1 }, { expireAfterSeconds: AUDIT_DAYS * 86400 }),
    // Live visitors: kept a few minutes after their last ping; also serves the live count.
    s.presence.createIndex({ lastSeen: 1 }, { expireAfterSeconds: 600 }),
    // Server metric rollups: dashboards read one kind and bucket size over a time range.
    s.rollups.createIndex({ kind: 1, gran: 1, t: 1, env: 1 }),
    s.rollups.createIndex({ expireAt: 1 }, { expireAfterSeconds: 0 }),
    s.healthSamples.createIndex({ ts: 1 }, { expireAfterSeconds: HEALTH_SAMPLE_DAYS * 86400 }),
    s.catalog.createIndex({ prefix: 1 }),
    s.catalog.createIndex({ lastSeen: 1 }, { expireAfterSeconds: CATALOG_DAYS * 86400 }),
    s.ingestBatches.createIndex({ at: 1 }, { expireAfterSeconds: 86400 }),
    ...EXPIRING.map((name) => ensureTtl(s.db, name, ttlSeconds)),
  ]);
}

// The TTL index on `ts` also serves time-range queries.
async function ensureTtl(db: Db, name: string, seconds: number) {
  try {
    await db.collection(name).createIndex({ ts: 1 }, { name: "ts_ttl", expireAfterSeconds: seconds });
  } catch (err) {
    // RETENTION_DAYS changed: update the existing index in place.
    if (!(err instanceof MongoServerError) || err.codeName !== "IndexOptionsConflict") throw err;
    await db.command({ collMod: name, index: { name: "ts_ttl", expireAfterSeconds: seconds } });
  }
}

/**
 * Sessions and click tracking were removed (2026-12-22). Frees their storage
 * once: deletes click events, removes session ids, and drops their indexes.
 * Cheap when there is nothing left to remove.
 */
async function removeSessionData(s: Store) {
  try {
    // Untyped handles: these fields are no longer part of the document types.
    const events = s.db.collection("events");
    const errors = s.db.collection("errors");
    const withId = { sessionId: { $exists: true } };
    await Promise.all([
      events.deleteMany({ type: "click" }),
      events.updateMany(withId, { $unset: { sessionId: "" } }),
      errors.updateMany(withId, { $unset: { sessionId: "" } }),
    ]);
    for (const c of [events, errors]) {
      if (await c.indexExists("sessionId_1_ts_1")) await c.dropIndex("sessionId_1_ts_1");
    }
  } catch (err) {
    console.error("Failed to remove old session data:", err instanceof Error ? err.message : err);
  }
}
