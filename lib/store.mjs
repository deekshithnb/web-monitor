// Event storage. MongoDB when MONGODB_URI is set, otherwise an in-memory
// buffer (data is lost on restart).

const MAX_QUERY_EVENTS = 50000;

const matches = (e, { fromMs, toMs, appId, env }) =>
  e.ts >= fromMs &&
  e.ts <= toMs &&
  (!appId || appId === "all" || e.appId === appId) &&
  (!env || env === "all" || e.env === env);

const appLabel = (id, host) => (host ? `${id} (${host})` : id);

function createMemoryStore({ maxEvents }) {
  const events = [];
  return {
    kind: "memory",
    async insert(batch) {
      events.push(...batch);
      if (events.length > maxEvents) events.splice(0, events.length - maxEvents);
    },
    async query(filter) {
      return events.filter((e) => matches(e, filter)).slice(-MAX_QUERY_EVENTS);
    },
    async listApps() {
      const apps = new Map();
      for (const e of events) {
        if (!apps.has(e.appId)) apps.set(e.appId, appLabel(e.appId, e.host));
      }
      return [...apps].map(([id, label]) => ({ id, label }));
    },
    async listEnvs() {
      return [...new Set(events.map((e) => e.env).filter(Boolean))];
    },
    async close() {},
  };
}

async function createMongoStore({ uri, dbName, retentionDays }) {
  const { MongoClient } = await import("mongodb");
  const client = new MongoClient(uri, { appName: "web-monitor" });
  await client.connect();
  const col = client.db(dbName).collection("events");

  await col.createIndex({ appId: 1, env: 1, ts: -1 });
  await col.createIndex({ ts: -1 });
  // TTL indexes only work on Date fields, so each event also stores `at`.
  await col.createIndex(
    { at: 1 },
    { expireAfterSeconds: Math.round(retentionDays * 86400) },
  );

  return {
    kind: "mongodb",
    async insert(batch) {
      if (!batch.length) return;
      await col.insertMany(
        batch.map((e) => ({ ...e, at: new Date(e.ts) })),
        { ordered: false },
      );
    },
    async query({ fromMs, toMs, appId, env }) {
      const q = { ts: { $gte: fromMs, $lte: toMs } };
      if (appId && appId !== "all") q.appId = appId;
      if (env && env !== "all") q.env = env;
      const docs = await col
        .find(q, { projection: { _id: 0, at: 0 } })
        .sort({ ts: -1 })
        .limit(MAX_QUERY_EVENTS)
        .toArray();
      return docs.reverse();
    },
    async listApps() {
      const rows = await col
        .aggregate([{ $group: { _id: "$appId", host: { $first: "$host" } } }])
        .toArray();
      return rows.map((r) => ({ id: r._id, label: appLabel(r._id, r.host) }));
    },
    async listEnvs() {
      return (await col.distinct("env")).filter(Boolean);
    },
    async close() {
      await client.close();
    },
  };
}

export async function createStore({
  mongoUri,
  dbName = "web_monitor",
  retentionDays = 14,
  maxMemoryEvents = 10000,
}) {
  if (mongoUri) return createMongoStore({ uri: mongoUri, dbName, retentionDays });
  return createMemoryStore({ maxEvents: maxMemoryEvents });
}
