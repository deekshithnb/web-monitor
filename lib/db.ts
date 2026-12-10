import { MongoClient, MongoServerError, type Collection, type Db } from "mongodb";
import type { ErrorDoc, EventDoc, IssueDoc, LogDoc, SpanDoc } from "./types";

export type Store = {
  db: Db;
  events: Collection<EventDoc>;
  errors: Collection<ErrorDoc>;
  issues: Collection<IssueDoc>;
  spans: Collection<SpanDoc>;
  logs: Collection<LogDoc>;
};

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
    db,
    events: db.collection("events"),
    errors: db.collection("errors"),
    issues: db.collection("issues"),
    spans: db.collection("spans"),
    logs: db.collection("logs"),
  };
  await ensureIndexes(store);
  return store;
}

/** Environments seen in the retention window; some only send server data. */
export async function listEnvs() {
  const s = await getStore();
  const recent = { ts: { $gte: new Date(Date.now() - retentionDays() * 86400_000) } };
  const lists = await Promise.all([s.events, s.errors, s.spans, s.logs].map((c) => c.distinct("env", recent)));
  return [...new Set(lists.flat())].filter((e): e is string => typeof e === "string").sort();
}

// Kept to what the dashboard queries need: on the free Atlas tier, indexes
// count against the same 512 MB as the data.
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
