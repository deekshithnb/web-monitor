import { ObjectId } from "mongodb";
import { getStore } from "../db";
import type { AlertChannelDoc, AlertChannelType, AlertRuleDoc } from "../types";

// Reading and saving alert rules and channels, and the history.

export const CHANNEL_TYPES: Record<AlertChannelType, string> = {
  slack: "Slack",
  webhook: "Webhook",
  email: "Email",
};

export const HISTORY_SIZE = 50;

export const parseId = (id: string) => (ObjectId.isValid(id) && /^[0-9a-f]{24}$/.test(id) ? new ObjectId(id) : null);

export async function getAlertsOverview() {
  const s = await getStore();
  const [rules, channels, events, run] = await Promise.all([
    s.alertRules.find().sort({ createdAt: 1 }).toArray(),
    s.alertChannels.find().sort({ createdAt: 1 }).toArray(),
    s.alertEvents.find().sort({ firedAt: -1 }).limit(HISTORY_SIZE).toArray(),
    s.alertState.findOne({ _id: "run" }),
  ]);
  return { rules, channels, events, lastRunAt: run?.lastRunAt };
}

export type AlertsOverview = Awaited<ReturnType<typeof getAlertsOverview>>;

export async function getRule(id: ObjectId) {
  return (await getStore()).alertRules.findOne({ _id: id });
}

export async function listChannels() {
  return (await getStore()).alertChannels.find().sort({ createdAt: 1 }).toArray();
}

export async function getChannel(id: ObjectId) {
  return (await getStore()).alertChannels.findOne({ _id: id });
}

export async function insertRules(rules: AlertRuleDoc[]) {
  if (rules.length) await (await getStore()).alertRules.insertMany(rules);
}

export async function saveRule(id: ObjectId | null, rule: Omit<AlertRuleDoc, "createdAt">) {
  const s = await getStore();
  if (id) await s.alertRules.updateOne({ _id: id }, { $set: rule });
  else await s.alertRules.insertOne({ ...rule, createdAt: new Date() });
}

export async function setRuleEnabled(id: ObjectId, enabled: boolean) {
  await (await getStore()).alertRules.updateOne({ _id: id }, { $set: { enabled, updatedAt: new Date() } });
}

export async function deleteRule(id: ObjectId) {
  const s = await getStore();
  await s.alertRules.deleteOne({ _id: id });
  // Cooldown records of the rule ("<ruleId>:<key>").
  await s.alertState.deleteMany({ _id: { $regex: `^${id.toHexString()}:` } });
}

export async function deleteChannel(id: ObjectId) {
  const s = await getStore();
  await s.alertChannels.deleteOne({ _id: id });
  await s.alertRules.updateMany({ channelIds: id }, { $pull: { channelIds: id } });
}

const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

/** Reads and checks the channel form. A blank secret on edit keeps the saved one. */
export function parseChannelForm(form: FormData, existing: AlertChannelDoc | null) {
  const type = String(form.get("type")) as AlertChannelType;
  if (!(type in CHANNEL_TYPES)) return { ok: false as const, error: "Unknown channel type" };
  const name = String(form.get("name") ?? "").trim().slice(0, 100) || CHANNEL_TYPES[type];
  const channel: Omit<AlertChannelDoc, "createdAt"> = { name, type, updatedAt: new Date() };

  if (type === "email") {
    const emails = String(form.get("emails") ?? "")
      .split(/[\s,;]+/)
      .map((e) => e.trim())
      .filter(Boolean);
    if (!emails.length) return { ok: false as const, error: "Add at least one email address" };
    const bad = emails.find((e) => !EMAIL.test(e) || e.length > 200);
    if (bad) return { ok: false as const, error: `Not an email address: ${bad}` };
    if (emails.length > 20) return { ok: false as const, error: "At most 20 addresses per channel" };
    channel.emails = [...new Set(emails)];
  } else {
    const raw = String(form.get("url") ?? "").trim();
    // On edit the URL field is left empty to keep the saved one (it is a secret).
    const url = raw || existing?.url || "";
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return { ok: false as const, error: type === "slack" ? "Paste the Slack incoming webhook URL" : "Enter the webhook URL" };
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return { ok: false as const, error: "The URL must start with https://" };
    }
    channel.url = parsed.href;
    if (type === "webhook") {
      const secret = String(form.get("secret") ?? "").trim();
      channel.secret = form.get("clearSecret") === "on" ? undefined : secret || existing?.secret;
    }
  }
  return { ok: true as const, channel };
}

export async function saveChannel(id: ObjectId | null, channel: Omit<AlertChannelDoc, "createdAt">) {
  const s = await getStore();
  if (id) {
    const unset = channel.secret === undefined ? { $unset: { secret: "" as const } } : {};
    await s.alertChannels.updateOne({ _id: id }, { $set: channel, ...unset });
    return id;
  }
  const { insertedId } = await s.alertChannels.insertOne({ ...channel, createdAt: new Date() });
  return insertedId;
}

/** Shows where a channel sends without revealing the secret part of its URL. */
export function channelTarget(c: Pick<AlertChannelDoc, "type" | "url" | "emails">) {
  if (c.type === "email") return (c.emails ?? []).join(", ");
  if (!c.url) return "—";
  try {
    const u = new URL(c.url);
    return `${u.host}/…${c.url.slice(-4)}`;
  } catch {
    return "—";
  }
}
