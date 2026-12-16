import type { ObjectId } from "mongodb";
import { getStore } from "../db";
import type { AlertChannelDoc, AlertEventDoc, AlertRuleDoc } from "../types";
import { evaluateRule } from "./checks";
import { deliver, monitorUrl, type AlertMessage } from "./deliver";

// One alert check: evaluates every enabled rule, applies cooldowns, sends
// messages and records them in the history. Runs after ingest, from the
// check endpoint (cron) and from a timer on long-running servers; a lock in
// MongoDB makes sure only one runs at a time across all of them.

const LOCK_MS = 55_000;
/**
 * Checks closer together than this are skipped (unless forced). Short, so a
 * check triggered by a new error is not skipped because the timer ran just
 * before; each check is a few indexed queries.
 */
const MIN_INTERVAL_MS = 5_000;
/** The first check ever only looks this far back. */
const FIRST_LOOKBACK_MS = 10 * 60_000;

export type RunResult = { ran: boolean; rules: number; fired: number; errors: string[] };

let lastLocalAttempt = 0;

/**
 * Runs a check if none ran in the last 5 seconds. Cheap to call often: it
 * returns early in-process before touching the database.
 */
export async function maybeRunAlertChecks(origin?: string) {
  if (Date.now() - lastLocalAttempt < MIN_INTERVAL_MS) return null;
  lastLocalAttempt = Date.now();
  return runAlertChecks({ origin });
}

export async function runAlertChecks({ origin, force = false }: { origin?: string; force?: boolean } = {}): Promise<RunResult> {
  const s = await getStore();
  const now = new Date();
  const result: RunResult = { ran: false, rules: 0, fired: 0, errors: [] };

  // Take the lock: free (or expired), and the last run long enough ago.
  let previous;
  try {
    previous = await s.alertState.findOneAndUpdate(
      {
        _id: "run",
        $and: [
          { $or: [{ lockedUntil: { $exists: false } }, { lockedUntil: { $lt: now } }] },
          ...(force ? [] : [{ $or: [{ lastRunAt: { $exists: false } }, { lastRunAt: { $lt: new Date(now.getTime() - MIN_INTERVAL_MS) } }] }]),
        ],
      },
      { $set: { lockedUntil: new Date(now.getTime() + LOCK_MS) } },
      { upsert: true, returnDocument: "before" },
    );
  } catch (err) {
    // The upsert collides with the existing document when the conditions
    // fail: another check holds the lock or ran recently.
    if ((err as { code?: number }).code === 11000) return result;
    throw err;
  }
  result.ran = true;
  const since = previous?.lastRunAt ?? new Date(now.getTime() - FIRST_LOOKBACK_MS);

  try {
    const rules = await s.alertRules.find({ enabled: true }).toArray();
    result.rules = rules.length;
    const channels = await s.alertChannels.find({ _id: { $in: rules.flatMap((r) => r.channelIds) } }).toArray();
    const byId = new Map(channels.map((c) => [c._id.toHexString(), c]));

    for (const rule of rules) {
      try {
        const triggers = await evaluateRule(rule, since, now);
        for (const trigger of triggers) {
          if (!(await claimCooldown(rule, trigger.key, now))) continue;
          const targets = rule.channelIds.map((id) => byId.get(id.toHexString())).filter((c) => c !== undefined);
          await fire(rule, { ...trigger, kind: rule.kind, ruleName: rule.name, firedAt: now }, targets, monitorUrl(origin));
          result.fired++;
        }
      } catch (err) {
        const message = `${rule.name}: ${err instanceof Error ? err.message : String(err)}`;
        console.error("Alert rule failed:", message);
        result.errors.push(message);
      }
    }
  } finally {
    // The next check starts where this one ended, so nothing created in
    // between is missed or reported twice.
    await s.alertState.updateOne({ _id: "run" }, { $set: { lastRunAt: now, lockedUntil: new Date(0) } });
  }
  return result;
}

// Records the alert time for this rule and subject unless it fired within
// the cooldown. Atomic, so two servers cannot both send it.
async function claimCooldown(rule: AlertRuleDoc & { _id: ObjectId }, key: string, now: Date) {
  const s = await getStore();
  const id = `${rule._id.toHexString()}:${key}`.slice(0, 500);
  const cutoff = new Date(now.getTime() - rule.cooldownMinutes * 60_000);
  try {
    await s.alertState.updateOne(
      { _id: id, $or: [{ lastFiredAt: { $exists: false } }, { lastFiredAt: { $lte: cutoff } }] },
      { $set: { lastFiredAt: now } },
      { upsert: true },
    );
    return true;
  } catch (err) {
    if ((err as { code?: number }).code === 11000) return false;
    throw err;
  }
}

async function fire(
  rule: (AlertRuleDoc & { _id: ObjectId }) | null,
  msg: AlertMessage,
  channels: (AlertChannelDoc & { _id: ObjectId })[],
  base: string,
) {
  const s = await getStore();
  const deliveries = await Promise.all(channels.map((c) => deliver(c, msg, base)));
  const event: AlertEventDoc = {
    ruleId: rule?._id,
    ruleName: msg.ruleName,
    kind: msg.test ? "test" : (msg.kind as AlertEventDoc["kind"]),
    key: msg.key,
    title: msg.title,
    lines: msg.lines,
    path: msg.path,
    firedAt: msg.firedAt,
    deliveries,
  };
  await Promise.all([
    s.alertEvents.insertOne(event),
    rule ? s.alertRules.updateOne({ _id: rule._id }, { $set: { lastFiredAt: msg.firedAt } }) : null,
    ...deliveries.map((d) =>
      s.alertChannels.updateOne({ _id: d.channelId }, { $set: { lastDelivery: { ok: d.ok, at: msg.firedAt, error: d.error } } }),
    ),
  ]);
  for (const d of deliveries) if (!d.ok) console.error(`Alert delivery to ${d.name} (${d.type}) failed: ${d.error}`);
  return deliveries;
}

/** Sends a test message to one channel and records it in the history. */
export async function sendTestAlert(channel: AlertChannelDoc & { _id: ObjectId }, origin?: string) {
  const [delivery] = await fire(
    null,
    {
      key: "test",
      kind: "test",
      ruleName: "Test message",
      title: "Alerts are set up",
      lines: [`This is a test from the “${channel.name}” channel. Real alerts look the same.`],
      path: "/alerts",
      firedAt: new Date(),
      test: true,
    },
    [channel],
    monitorUrl(origin),
  );
  return delivery!;
}
