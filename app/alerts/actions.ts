"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { describeRule, parseRuleForm, recommendedRules } from "@/lib/alerts/rules";
import { runAlertChecks, sendTestAlert } from "@/lib/alerts/run";
import {
  channelTarget,
  deleteChannel,
  deleteRule,
  getChannel,
  getRule,
  insertRules,
  listChannels,
  parseChannelForm,
  parseId,
  saveChannel,
  saveRule,
  setRuleEnabled,
} from "@/lib/alerts/store";
import { recordAudit } from "@/lib/audit";
import { requireAdmin } from "@/lib/session";
import type { AlertRuleDoc } from "@/lib/types";

// Alert settings. Each action checks for an admin session (actions are plain
// POST endpoints), records the change in the activity log, and sends the
// browser back to a page with a short notice.

/** What a rule does, for comparing before and after in the activity log. */
const ruleSummary = (r: Pick<AlertRuleDoc, "kind" | "params" | "source" | "env" | "cooldownMinutes" | "channelIds">) =>
  `${describeRule(r)}; ${r.env === "all" ? "all environments" : r.env}; cooldown ${r.cooldownMinutes} min; ${r.channelIds.length} channel(s)`;

const back = (path: string, params: Record<string, string>): never => {
  revalidatePath("/alerts", "layout");
  redirect(`${path}?${new URLSearchParams(params)}`);
};

async function requestOrigin() {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host");
  return host ? `${h.get("x-forwarded-proto") ?? "http"}://${host}` : undefined;
}

export async function saveRuleAction(form: FormData) {
  const actor = await requireAdmin();
  const idRaw = String(form.get("id") ?? "");
  const id = idRaw ? parseId(idRaw) : null;
  const parsed = parseRuleForm(form);
  if (!parsed.ok) {
    back(`/alerts/rules/${idRaw || "new"}`, { kind: String(form.get("kind") ?? ""), error: parsed.error });
  } else {
    const before = id ? await getRule(id) : null;
    await saveRule(id, parsed.rule);
    const after = ruleSummary(parsed.rule);
    const changed = before ? ruleSummary(before) : null;
    await recordAudit(
      actor,
      before ? "rule.updated" : "rule.created",
      { type: "rule", id: id?.toHexString(), label: parsed.rule.name },
      changed && changed !== after ? `${changed} → ${after}` : after,
    );
    back("/alerts", { notice: `Saved “${parsed.rule.name}”` });
  }
}

export async function toggleRuleAction(form: FormData) {
  const actor = await requireAdmin();
  const id = parseId(String(form.get("id") ?? ""));
  const rule = id ? await getRule(id) : null;
  if (id && rule) {
    const enabled = form.get("enabled") === "true";
    await setRuleEnabled(id, enabled);
    await recordAudit(actor, enabled ? "rule.enabled" : "rule.disabled", { type: "rule", id: id.toHexString(), label: rule.name });
  }
  back("/alerts", {});
}

export async function deleteRuleAction(form: FormData) {
  const actor = await requireAdmin();
  const id = parseId(String(form.get("id") ?? ""));
  const rule = id ? await getRule(id) : null;
  if (id && rule) {
    await deleteRule(id);
    await recordAudit(actor, "rule.deleted", { type: "rule", label: rule.name }, ruleSummary(rule));
  }
  back("/alerts", { notice: "Rule deleted" });
}

export async function addRecommendedRulesAction(form: FormData) {
  const actor = await requireAdmin();
  const env = String(form.get("env") ?? "all").slice(0, 50) || "all";
  const channels = await listChannels();
  const rules = recommendedRules(env, channels.map((c) => c._id));
  await insertRules(rules);
  await recordAudit(actor, "rule.created", { type: "rule", label: "Recommended rules" }, rules.map((r) => r.name).join(", "));
  back("/alerts", { notice: "Added the recommended rules" });
}

export async function saveChannelAction(form: FormData) {
  const actor = await requireAdmin();
  const idRaw = String(form.get("id") ?? "");
  const id = idRaw ? parseId(idRaw) : null;
  const existing = id ? await getChannel(id) : null;
  const parsed = parseChannelForm(form, existing);
  if (!parsed.ok) {
    back(`/alerts/channels/${idRaw || "new"}`, { type: String(form.get("type") ?? ""), error: parsed.error });
  } else {
    const savedId = await saveChannel(id, parsed.channel);
    // Never the URL or secret itself: channelTarget masks them.
    await recordAudit(
      actor,
      existing ? "channel.updated" : "channel.created",
      { type: "channel", id: savedId.toHexString(), label: parsed.channel.name },
      `${parsed.channel.type}: ${channelTarget(parsed.channel)}`,
    );
    back("/alerts", { notice: `Saved “${parsed.channel.name}”. Send a test message to check it.` });
  }
}

export async function deleteChannelAction(form: FormData) {
  const actor = await requireAdmin();
  const id = parseId(String(form.get("id") ?? ""));
  const channel = id ? await getChannel(id) : null;
  if (id && channel) {
    await deleteChannel(id);
    await recordAudit(actor, "channel.deleted", { type: "channel", label: channel.name }, `${channel.type}: ${channelTarget(channel)}`);
  }
  back("/alerts", { notice: "Channel deleted" });
}

export async function testChannelAction(form: FormData) {
  const actor = await requireAdmin();
  const id = parseId(String(form.get("id") ?? ""));
  const channel = id ? await getChannel(id) : null;
  if (!channel) back("/alerts", { error: "Channel not found" });
  const result = await sendTestAlert(channel!, await requestOrigin());
  await recordAudit(
    actor,
    "channel.tested",
    { type: "channel", id: channel!._id.toHexString(), label: channel!.name },
    result.ok ? "sent" : `failed: ${result.error}`,
  );
  back("/alerts", result.ok ? { notice: `Test message sent to “${channel!.name}”` } : { error: `“${channel!.name}”: ${result.error}` });
}

export async function runChecksAction() {
  await requireAdmin();
  const result = await runAlertChecks({ origin: await requestOrigin(), force: true });
  back(
    "/alerts",
    result.ran
      ? result.errors.length
        ? { error: `Checked ${result.rules} rules; ${result.errors.join("; ")}` }
        : { notice: `Checked ${result.rules} rules: ${result.fired} ${result.fired === 1 ? "alert" : "alerts"} sent` }
      : { notice: "A check is already running; try again in a minute" },
  );
}
