"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { parseRuleForm, recommendedRules } from "@/lib/alerts/rules";
import { runAlertChecks, sendTestAlert } from "@/lib/alerts/run";
import {
  deleteChannel,
  deleteRule,
  getChannel,
  insertRules,
  listChannels,
  parseChannelForm,
  parseId,
  saveChannel,
  saveRule,
  setRuleEnabled,
} from "@/lib/alerts/store";
import { requireSession } from "@/lib/session";

// Alert settings. Each action checks the session (actions are plain POST
// endpoints) and sends the browser back to a page with a short notice.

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
  await requireSession();
  const idRaw = String(form.get("id") ?? "");
  const id = idRaw ? parseId(idRaw) : null;
  const parsed = parseRuleForm(form);
  if (!parsed.ok) {
    back(`/alerts/rules/${idRaw || "new"}`, { kind: String(form.get("kind") ?? ""), error: parsed.error });
  } else {
    await saveRule(id, parsed.rule);
    back("/alerts", { notice: `Saved “${parsed.rule.name}”` });
  }
}

export async function toggleRuleAction(form: FormData) {
  await requireSession();
  const id = parseId(String(form.get("id") ?? ""));
  if (id) await setRuleEnabled(id, form.get("enabled") === "true");
  back("/alerts", {});
}

export async function deleteRuleAction(form: FormData) {
  await requireSession();
  const id = parseId(String(form.get("id") ?? ""));
  if (id) await deleteRule(id);
  back("/alerts", { notice: "Rule deleted" });
}

export async function addRecommendedRulesAction(form: FormData) {
  await requireSession();
  const env = String(form.get("env") ?? "all").slice(0, 50) || "all";
  const channels = await listChannels();
  await insertRules(recommendedRules(env, channels.map((c) => c._id)));
  back("/alerts", { notice: "Added the recommended rules" });
}

export async function saveChannelAction(form: FormData) {
  await requireSession();
  const idRaw = String(form.get("id") ?? "");
  const id = idRaw ? parseId(idRaw) : null;
  const existing = id ? await getChannel(id) : null;
  const parsed = parseChannelForm(form, existing);
  if (!parsed.ok) {
    back(`/alerts/channels/${idRaw || "new"}`, { type: String(form.get("type") ?? ""), error: parsed.error });
  } else {
    await saveChannel(id, parsed.channel);
    back("/alerts", { notice: `Saved “${parsed.channel.name}”. Send a test message to check it.` });
  }
}

export async function deleteChannelAction(form: FormData) {
  await requireSession();
  const id = parseId(String(form.get("id") ?? ""));
  if (id) await deleteChannel(id);
  back("/alerts", { notice: "Channel deleted" });
}

export async function testChannelAction(form: FormData) {
  await requireSession();
  const id = parseId(String(form.get("id") ?? ""));
  const channel = id ? await getChannel(id) : null;
  if (!channel) back("/alerts", { error: "Channel not found" });
  const result = await sendTestAlert(channel!, await requestOrigin());
  back("/alerts", result.ok ? { notice: `Test message sent to “${channel!.name}”` } : { error: `“${channel!.name}”: ${result.error}` });
}

export async function runChecksAction() {
  await requireSession();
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
