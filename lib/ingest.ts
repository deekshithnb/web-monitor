import { createHash, randomBytes } from "node:crypto";
import { MongoServerError } from "mongodb";
import { scrubText, scrubValue, stripQuery, stripUrlQueries } from "./scrub";
import { getStore } from "./db";
import { recordReleasesSeen } from "./deploys";
import { countryCode } from "./geo";
import { recordPresence } from "./live";
import { applyRollups, featureOff, healthInput, readHealthItem, readRollupItem, type RollupInput } from "./rollups";
import { errorTitle } from "./format";
import { DEVICES, type ClientFields, type Device, type ErrorDoc, type EventDoc, type HealthSampleDoc, type LogDoc, type LogLevel, type Source, type SpanDoc } from "./types";

// Turns ingest request bodies into stored documents. Two item formats are
// accepted (docs/lean-v1/README.md §6):
// - prototype items `{ type, appId, env, url, ts, data }`, sent by the current
//   browser script and the first server integration;
// - lean v1 items `{ kind, ts, data }` inside `{ app, env, release, source, events }`.

export const MAX_ITEMS = 500;

const VITALS = new Set(["LCP", "CLS", "INP", "FCP", "TTFB"]);
const LOG_LEVELS = new Set<LogLevel>(["debug", "info", "warn", "error"]);
// All-zero ids mean "no trace" in W3C Trace Context.
const TRACE_ID = /^(?!0{32})[0-9a-f]{32}$/;
const SPAN_ID = /^(?!0{16})[0-9a-f]{16}$/;
// Random ids from the browser script; anything else is dropped.
// The live visitor ping's random page id.
const PRESENCE_ID = /^[0-9a-zA-Z_-]{8,64}$/;

type Obj = Record<string, unknown>;

/** A browser visitor seen in this batch, for the live visitor count (not stored as telemetry). */
export type Presence = { app: string; env: string; id: string; route?: string } & Pick<ClientFields, "device" | "browser" | "os" | "country">;

export type Batch = {
  events: EventDoc[];
  errors: ErrorDoc[];
  spans: SpanDoc[];
  logs: LogDoc[];
  presence: Presence[];
  /** Server metrics (package 2.0+) to merge into rollups, and raw health samples. */
  rollups: RollupInput[];
  health: HealthSampleDoc[];
  /** Set by package 2.0+, so a retried batch is applied once. */
  batchId?: string;
  /** Metric items left out: unusable, or their feature is off on this monitor. */
  skipped: { invalid: number; featureOff: number };
};

/** `country` is set by the ingest route from request headers, never taken from the body. */
type Defaults = { app?: unknown; env?: unknown; release?: unknown; source?: unknown; client?: unknown; country?: unknown; batchId?: unknown };

// Batch ids from package 2.0+ (crypto.randomUUID).
const BATCH_ID = /^[0-9a-f-]{16,64}$/i;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, max = 200) => (v === undefined || v === null || v === "" ? undefined : scrubText(v, max));
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const id = (v: unknown, re: RegExp) => (typeof v === "string" && re.test(v) ? v : undefined);
function obj(v: unknown) {
  if (!isObj(v)) return undefined;
  const scrubbed = scrubValue(v) as Obj;
  // Empty objects would only take up space.
  return Object.keys(scrubbed).length ? scrubbed : undefined;
}
const MAX_PAGE_LOAD_MS = 10 * 60_000;
const NAVIGATION_TYPES = new Set(["navigate", "reload", "back_forward", "prerender"]);

const RESOURCE_KINDS = new Set(["image", "css", "script", "font", "media", "other"]);

const route = (v: unknown) => (v ? scrubText(stripQuery(v), 500) : undefined);

const DEVICE_SET = new Set<string>(DEVICES);
const BROWSER_WITH_VERSION = /^(.+?) (\d{1,4})$/;
const OS_VERSION = /^\d{1,3}(?:[./]\d{1,3})?$/;

/**
 * The visitor's device, browser and OS. The script sends them once per batch
 * (`client`); older scripts put browser and OS on page views and errors, which
 * win when present. "Chrome 131" is stored as browser "Chrome", version "131".
 */
export function readClient(client: unknown, data: Obj = {}): ClientFields {
  const c = isObj(client) ? client : {};
  const browserText = str(data.browser ?? c.browser, 50);
  const split = browserText ? BROWSER_WITH_VERSION.exec(browserText) : null;
  return {
    device: typeof c.device === "string" && DEVICE_SET.has(c.device) ? (c.device as Device) : undefined,
    browser: split ? split[1] : browserText,
    browserVersion: split?.[2],
    os: str(data.os ?? c.os, 30),
    osVersion: typeof c.osVersion === "string" && OS_VERSION.test(c.osVersion) ? c.osVersion : undefined,
  };
}

/**
 * Where a visit came from, on its first page view (script 2.8+): the
 * campaign's utm_source, utm_medium and utm_campaign tags, and whether the
 * link carried an ad click id (the id itself is not sent).
 */
function landing(data: Obj) {
  if (data.landing !== true) return {};
  const u = isObj(data.utm) ? data.utm : {};
  const utm = { source: str(u.source, 100), medium: str(u.medium, 100), campaign: str(u.campaign, 100) };
  return {
    landing: true,
    utm: utm.source || utm.medium || utm.campaign ? utm : undefined,
    paid: data.paid === true ? true : undefined,
  };
}

function toDate(v: unknown) {
  const ms = num(v);
  // Ignore clocks that are badly wrong rather than storing nonsense times.
  return ms && Math.abs(ms - Date.now()) < 7 * 86400_000 ? new Date(ms) : new Date();
}

/** Accepts a bare item, an array of items, or `{ key, events, ...defaults }`. */
export function readBody(parsed: unknown): { key?: string; items: unknown[]; defaults: Defaults } {
  if (Array.isArray(parsed)) return { items: parsed, defaults: {} };
  if (isObj(parsed) && Array.isArray(parsed.events)) {
    const { key, events, ...defaults } = parsed;
    return { key: typeof key === "string" ? key : undefined, items: events, defaults };
  }
  return { items: [parsed], defaults: {} };
}

export function normalize(items: unknown[], defaults: Defaults): Batch {
  const batch: Batch = {
    events: [],
    errors: [],
    spans: [],
    logs: [],
    presence: [],
    rollups: [],
    health: [],
    batchId: id(defaults.batchId, BATCH_ID),
    skipped: { invalid: 0, featureOff: 0 },
  };
  for (const raw of items.slice(0, MAX_ITEMS)) {
    if (!isObj(raw)) continue;
    if (typeof raw.kind === "string") addItem(batch, raw, defaults);
    else if (typeof raw.type === "string") addPrototypeItem(batch, raw, defaults);
  }
  dropNestedCalls(batch.spans);
  return batch;
}

function base(raw: Obj, defaults: Defaults, source: Source) {
  return {
    app: str(raw.app ?? raw.appId ?? defaults.app, 100) ?? "unknown",
    env: str(raw.env ?? defaults.env, 50) ?? "unknown",
    release: str(raw.release ?? defaults.release, 100),
    source,
    ts: toDate(raw.ts),
    host: str(raw.host),
  };
}

function addPrototypeItem(batch: Batch, raw: Obj, defaults: Defaults) {
  const data = isObj(raw.data) ? raw.data : {};
  const source: Source = typeof raw.type === "string" && raw.type.startsWith("server-") ? "server" : "browser";
  const ctx = { ...base(raw, defaults, source), route: route(raw.url) };
  const client: ClientFields = source === "browser" ? { ...readClient(defaults.client, data), country: countryCode(defaults.country) } : {};

  // The script sends a "presence" ping when a page opens and every minute
  // while its tab is visible; each open page counts as a live visitor.
  // Session ids and clicks from older script versions are not stored.
  const presenceId = raw.type === "presence" ? id(data.id, PRESENCE_ID) : undefined;
  if (source === "browser" && presenceId) {
    batch.presence.push({ app: ctx.app, env: ctx.env, id: presenceId, route: ctx.route, device: client.device, browser: client.browser, os: client.os, country: client.country });
  }

  switch (raw.type) {
    case "presence":
      return;
    case "vital": {
      const name = typeof data.name === "string" && VITALS.has(data.name) ? data.name : undefined;
      const value = num(data.value);
      if (!name || value === undefined) return;
      batch.events.push({ ...ctx, ...client, type: "vital", name, value, rating: str(data.rating, 30), data: obj({ attribution: data.attribution }) });
      return;
    }
    case "pageview":
      batch.events.push({ ...ctx, ...client, type: "pageview", data: obj({ referrer: data.referrer, ...landing(data) }) });
      return;
    case "pageload": {
      // A full page load: durationMs is the end of the load event, in ms
      // from navigation start. Values outside 0–10 minutes are clock or
      // tab-in-background noise.
      const load = num(data.load);
      if (load === undefined || load <= 0 || load > MAX_PAGE_LOAD_MS) return;
      const dcl = num(data.domContentLoaded);
      const navigationType = str(data.navigationType, 20);
      batch.events.push({
        ...ctx,
        ...client,
        type: "pageload",
        durationMs: Math.round(load),
        data: obj({
          domContentLoaded: dcl !== undefined && dcl > 0 && dcl <= load ? Math.round(dcl) : undefined,
          navigationType: navigationType && NAVIGATION_TYPES.has(navigationType) ? navigationType : undefined,
        }),
      });
      return;
    }
    case "longtask":
      batch.events.push({ ...ctx, type: "longtask", durationMs: num(data.duration), data: obj({ startTime: data.startTime }) });
      return;
    case "resource": {
      // A slow or large image, stylesheet, script or font (never a query string).
      const kind = typeof data.kind === "string" && RESOURCE_KINDS.has(data.kind) ? data.kind : undefined;
      const name = route(data.target);
      if (!kind || !name) return;
      batch.events.push({
        ...ctx,
        type: "resource",
        name: name.slice(0, 300),
        durationMs: num(data.duration),
        value: num(data.bytes),
        data: obj({ kind, cached: data.cached === true ? true : undefined, blocking: data.blocking === true ? true : undefined }),
      });
      return;
    }
    case "network": {
      const status = num(data.status);
      const failed = Boolean(data.error) || (status !== undefined && status >= 400);
      batch.events.push({
        ...ctx,
        type: "network",
        name: route(data.target),
        status,
        durationMs: num(data.duration),
        ok: !failed,
        // The trace the script started for this request (same-origin calls).
        traceId: id(data.traceId, TRACE_ID),
        data: obj({ error: data.error }),
      });
      return;
    }
    case "error":
    case "server-error": {
      const { name, message, stack, kind, browser, os, traceId: _traceId, ...rest } = data;
      pushError(batch, {
        ...ctx,
        name: str(name, 100),
        message: str(message, 2000) ?? "(no message)",
        stack: cleanStack(stack),
        kind: str(kind, 50) ?? (source === "browser" ? "error" : undefined),
        // Errors keep "Chrome 131" in one field, as the issue page shows it.
        browser: source === "browser" ? str(browser ?? (isObj(defaults.client) ? defaults.client.browser : undefined), 50) : undefined,
        os: client.os,
        device: client.device,
        country: client.country,
        route: route(data.routePath) ?? ctx.route,
        // Set by senders that trace requests, so the issue can open its trace.
        traceId: id(data.traceId, TRACE_ID),
        data: obj(rest),
      });
      // The Logs page shows browser console output next to server logs.
      if (kind === "console.error") pushLog(batch, { ...ctx, level: "error", message: data.message });
      return;
    }
    case "server-log":
      pushLog(batch, {
        ...ctx,
        level: data.level,
        message: data.message,
        traceId: data.traceId,
        spanId: data.spanId,
        attrs: data.attrs,
      });
      return;
    case "server-span":
      batch.spans.push({
        ...ctx,
        route: undefined,
        spanId: newSpanId(),
        name: str(data.name) ?? "unknown",
        kind: "client",
        durationMs: num(data.durationMs) ?? 0,
        ok: data.ok !== false,
        httpStatus: num(data.status),
        upstream: true,
        attrs: obj({ host: data.host, reason: data.reason, message: data.message }),
      });
      return;
  }
}

function addItem(batch: Batch, raw: Obj, defaults: Defaults) {
  const data = isObj(raw.data) ? raw.data : {};
  const source: Source = (raw.source ?? defaults.source) === "server" ? "server" : "browser";
  const ctx = {
    ...base(raw, defaults, source),
    route: route(data.route),
    traceId: id(data.traceId, TRACE_ID),
  };

  switch (raw.kind) {
    case "event": {
      const type = data.type;
      if (type !== "vital" && type !== "pageview" && type !== "longtask" && type !== "network") return;
      if (type === "vital" && !(typeof data.name === "string" && VITALS.has(data.name) && num(data.value) !== undefined)) return;
      batch.events.push({
        ...ctx,
        type,
        name: type === "network" ? route(data.name) : str(data.name, 100),
        value: num(data.value),
        rating: str(data.rating, 30),
        status: num(data.status),
        durationMs: num(data.durationMs),
        ok: typeof data.ok === "boolean" ? data.ok : undefined,
        data: obj(data.attrs),
      });
      return;
    }
    case "error":
      pushError(batch, {
        ...ctx,
        name: str(data.name, 100),
        message: str(data.message, 2000) ?? "(no message)",
        stack: cleanStack(data.stack),
        kind: str(data.errorKind, 50),
        browser: str(data.browser, 50),
        os: str(data.os, 50),
        data: obj(data.attrs),
      });
      return;
    case "span": {
      const name = data.name ? stripUrlQueries(scrubText(data.name, 200)) : "unknown";
      const kind = str(data.spanKind, 20) ?? "internal";
      const attrs = obj(data.attrs);
      const outgoing = kind === "client" ? outgoingCallName(name, attrs) : undefined;
      batch.spans.push({
        ...ctx,
        spanId: id(data.spanId, SPAN_ID) ?? newSpanId(),
        parentSpanId: id(data.parentSpanId, SPAN_ID),
        name: outgoing ?? name,
        kind,
        durationMs: num(data.durationMs) ?? 0,
        ok: data.ok !== false,
        httpStatus: num(data.httpStatus),
        upstream: data.upstream === true || outgoing ? true : undefined,
        attrs,
      });
      return;
    }
    case "log":
      pushLog(batch, { ...ctx, level: data.level, message: data.message, spanId: data.spanId, attrs: data.attrs });
      return;
    case "metric.route":
    case "metric.action":
    case "metric.event": {
      const kind = raw.kind.slice("metric.".length) as "route" | "action" | "event";
      if (featureOff(kind)) {
        batch.skipped.featureOff++;
        return;
      }
      const input = readRollupItem(kind, raw.data, ctx.app, ctx.env);
      if (input) batch.rollups.push(input);
      else batch.skipped.invalid++;
      return;
    }
    case "metric.health": {
      if (featureOff("health")) {
        batch.skipped.featureOff++;
        return;
      }
      const sample = readHealthItem(raw.data, ctx.app, ctx.env);
      if (sample) batch.health.push(sample);
      else batch.skipped.invalid++;
      return;
    }
  }
}

// A server's own HTTP calls to other services, as Next.js traces every
// server-side fetch: "fetch POST https://shop.example.com/graphql". They count
// as upstream calls (Requests page, alerts) without the site wrapping each
// call in traceUpstream(). Next.js's internal fetches are left out.
const FETCH_SPAN = /^fetch ([A-Z]+) https?:\/\/([^/\s]+)(\S*)$/;
// Ids in a path ("/products/12345", "/carts/9f1c…") would make every call its own row.
const ID_SEGMENT = /^(?:\d+|[0-9a-f]{8,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** "POST shop.example.com/graphql" for an outgoing HTTP call, or undefined for other client spans. */
export function outgoingCallName(name: string, attrs: Record<string, unknown> | undefined) {
  const type = attrs?.["next.span_type"];
  if (typeof type === "string" && type.includes("internalFetch")) return undefined;
  const m = FETCH_SPAN.exec(name);
  if (!m) return undefined;
  const path = (m[3] || "/")
    .split("/")
    .map((segment) => (ID_SEGMENT.test(segment) ? ":id" : segment))
    .join("/");
  return `${m[1]} ${m[2].toLowerCase()}${path}`.slice(0, 200);
}

/**
 * A fetch inside traceUpstream() is the same call twice: the named upstream
 * span and Next.js's fetch span under it. Only the named one counts.
 */
function dropNestedCalls(spans: SpanDoc[]) {
  const named = new Set(spans.filter((s) => s.upstream && !s.attrs?.["http.url"]).map((s) => s.spanId));
  for (const s of spans) if (s.kind === "client" && s.parentSpanId && named.has(s.parentSpanId) && s.attrs?.["http.url"]) s.upstream = undefined;
}

type LogContext = Omit<LogDoc, "level" | "message" | "traceId" | "spanId" | "attrs">;

function pushLog(
  batch: Batch,
  { level, message, traceId, spanId, attrs, ...ctx }: LogContext & Partial<Record<"level" | "message" | "traceId" | "spanId" | "attrs", unknown>>,
) {
  const text = str(message, 4000);
  if (!text) return;
  batch.logs.push({
    ...ctx,
    level: LOG_LEVELS.has(level as LogLevel) ? (level as LogLevel) : "info",
    message: text,
    traceId: id(traceId, TRACE_ID),
    spanId: id(spanId, SPAN_ID),
    attrs: obj(attrs),
  });
}

// Stack frames are "at fn (url:line:col)" (Chrome) or "fn@url:line:col"
// (Firefox, Safari). Query strings in their script URLs can carry tokens or
// a per-deploy id, so they are removed from frame lines.
const FRAME_LINE = /^\s*at |@/;

function cleanStack(stack: unknown) {
  const text = str(stack, 8000);
  return text
    ?.split("\n")
    .map((line) => (FRAME_LINE.test(line) ? line.replace(/\?[^\s:)]*/g, "") : line))
    .join("\n");
}

function pushError(batch: Batch, e: Omit<ErrorDoc, "fingerprint">) {
  // Without a stack, the script URL still separates groups.
  const filename = typeof e.data?.filename === "string" ? e.data.filename : "";
  batch.errors.push({ ...e, fingerprint: fingerprint(e.source, e.name, e.message, e.stack || filename) });
}

const newSpanId = () => randomBytes(8).toString("hex");

// Groups occurrences of the same error: ids, numbers and line/column
// positions are replaced so they do not split one problem into many issues.
export function fingerprint(source: string, name = "", message: string, location = "") {
  const normalizedMessage = message
    .replace(/\b[0-9a-f]{8,}\b/gi, "<id>")
    .replace(/\d+/g, "<n>")
    .slice(0, 300);
  const frames = location
    .split("\n")
    .map((line) => line.trim())
    // Frame lines only (Chrome "at …", Firefox/Safari "fn@url"), or a bare
    // script URL; not the "TypeError: …" message line.
    .filter((line) => line.startsWith("at ") || line.includes("@") || /^https?:\/\//.test(line))
    .slice(0, 3)
    // Build hashes in chunk names change on every deploy.
    .map((line) => line.replace(/:\d+(:\d+)?\)?$/, "").replace(/[0-9a-f]{8,}/gi, "<id>"))
    .join("|");
  return createHash("sha1").update(`${source}|${name}|${normalizedMessage}|${frames}`).digest("hex").slice(0, 16);
}

/** A pending claim older than this is from an attempt that died; a retry takes it over. */
const STALE_CLAIM_MS = 60_000;

/**
 * Claims a batch id before its writes. "done": applied before, skip it.
 * "busy": another request is writing it right now (a retry that arrived
 * early), so the sender should try again later. "claimed": write it.
 */
async function claimBatch(batchId: string): Promise<"claimed" | "done" | "busy"> {
  const s = await getStore();
  const now = new Date();
  try {
    await s.ingestBatches.insertOne({ _id: batchId, at: now, state: "pending" });
    return "claimed";
  } catch (err) {
    if (!(err instanceof MongoServerError) || err.code !== 11000) throw err;
  }
  const existing = await s.ingestBatches.findOne({ _id: batchId });
  // Gone: its write failed and released it a moment ago; the sender retries.
  if (!existing) return "busy";
  if (existing.state !== "pending") return "done";
  if (now.getTime() - existing.at.getTime() < STALE_CLAIM_MS) return "busy";
  const taken = await s.ingestBatches.updateOne({ _id: batchId, state: "pending", at: existing.at }, { $set: { at: now } });
  return taken.modifiedCount ? "claimed" : "busy";
}

/**
 * Stores a batch. With a batch id (package 2.0+) the id is claimed first:
 * a batch already applied is skipped whole, and one being written by
 * another request right now is reported busy so the sender retries later.
 * A failed write releases the claim, so the retry applies the batch.
 * Returns that state and how many metric names the per-project limits
 * folded into "(other)".
 */
export async function writeBatch(batch: Batch): Promise<{ duplicate: boolean; busy?: boolean; limited: number }> {
  const s = await getStore();
  if (batch.batchId) {
    const claim = await claimBatch(batch.batchId);
    if (claim !== "claimed") return { duplicate: claim === "done", busy: claim === "busy", limited: 0 };
  }
  try {
    return await writeClaimed(batch);
  } catch (err) {
    if (batch.batchId) await s.ingestBatches.deleteOne({ _id: batch.batchId, state: "pending" }).catch(() => undefined);
    throw err;
  }
}

async function writeClaimed(batch: Batch): Promise<{ duplicate: boolean; limited: number }> {
  const s = await getStore();
  const writes: Promise<unknown>[] = [];
  let limited = 0;
  if (batch.rollups.length || batch.health.length) {
    writes.push(applyRollups([...batch.rollups, ...batch.health.map(healthInput)]).then((r) => (limited = r.dropped)));
  }
  if (batch.health.length) writes.push(s.healthSamples.insertMany(batch.health, { ordered: false }));
  if (batch.events.length) writes.push(s.events.insertMany(batch.events, { ordered: false }));
  if (batch.spans.length) {
    writes.push(
      s.spans.insertMany(batch.spans, { ordered: false }).then(async () => {
        // A named upstream span ends after its fetch, so the fetch may have come in an earlier batch.
        const named = batch.spans.filter((x) => x.upstream && !x.attrs?.["http.url"] && x.traceId);
        if (!named.length) return;
        await s.spans.updateMany(
          { traceId: { $in: named.map((x) => x.traceId!) }, parentSpanId: { $in: named.map((x) => x.spanId) }, kind: "client", upstream: true },
          { $unset: { upstream: "" } },
        );
      }),
    );
  }
  if (batch.logs.length) writes.push(s.logs.insertMany(batch.logs, { ordered: false }));
  if (batch.errors.length) {
    writes.push(s.errors.insertMany(batch.errors, { ordered: false }));
    writes.push(s.issues.bulkWrite(batch.errors.map(issueUpsert), { ordered: false }));
  }
  if (batch.presence.length) {
    writes.push(
      recordPresence(batch.presence).catch((err) =>
        console.error("Failed to record presence:", err instanceof Error ? err.message : err),
      ),
    );
  }
  // Marks when each release first reached the monitor (deploy markers, release
  // health). A failure here must not fail the batch, or senders would retry it.
  writes.push(
    recordReleasesSeen([...batch.events, ...batch.errors, ...batch.spans, ...batch.logs]).catch((err) =>
      console.error("Failed to record release:", err instanceof Error ? err.message : err),
    ),
  );
  await Promise.all(writes);
  if (batch.batchId) {
    await s.ingestBatches.updateOne({ _id: batch.batchId }, { $set: { state: "done", at: new Date() } }).catch(() => undefined);
  }
  return { duplicate: false, limited };
}

// One error occurrence updates its issue. An update pipeline is used so a
// resolved issue can be reopened in the same write: only by an occurrence
// newer than the resolution, so late-arriving old errors do not reopen it.
// Ignored issues stay ignored. Strings go through $literal because values
// starting with "$" would otherwise be read as field paths.
function issueUpsert(e: ErrorDoc) {
  const title = errorTitle(e.name, e.message).slice(0, 300);
  const reopen = { $and: [{ $eq: ["$status", "resolved"] }, { $gt: [e.ts, "$resolvedAt"] }] };
  const isLatest = { $gte: [e.ts, { $ifNull: ["$lastSeen", e.ts] }] };
  const latest = (value: string | undefined, field: string) =>
    value === undefined ? `$${field}` : { $cond: [isLatest, { $literal: value }, `$${field}`] };

  return {
    updateOne: {
      filter: { app: e.app, env: e.env, fingerprint: e.fingerprint },
      update: [
        {
          $set: {
            title: { $ifNull: ["$title", { $literal: title }] },
            source: { $ifNull: ["$source", e.source] },
            firstSeen: { $min: [{ $ifNull: ["$firstSeen", e.ts] }, e.ts] },
            count: { $add: [{ $ifNull: ["$count", 0] }, 1] },
            lastRelease: latest(e.release, "lastRelease"),
            // Set only when this occurrence creates the issue (no firstSeen yet).
            firstRelease: {
              $cond: [{ $eq: [{ $type: "$firstSeen" }, "missing"] }, e.release === undefined ? "$$REMOVE" : { $literal: e.release }, "$firstRelease"],
            },
            lastRoute: latest(e.route, "lastRoute"),
            lastSeen: { $max: [{ $ifNull: ["$lastSeen", e.ts] }, e.ts] },
            status: { $cond: [reopen, "open", { $ifNull: ["$status", "open"] }] },
            resolvedAt: { $cond: [reopen, "$$REMOVE", "$resolvedAt"] },
            // Server time, so alert checks are not misled by browser clocks.
            // Issues from before this field existed take their firstSeen, so
            // their next occurrence is not mistaken for a new issue.
            createdAt: { $ifNull: ["$createdAt", { $ifNull: ["$firstSeen", "$$NOW"] }] },
            reopenedAt: { $cond: [reopen, "$$NOW", "$reopenedAt"] },
          },
        },
      ],
      upsert: true,
    },
  };
}
