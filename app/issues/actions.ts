"use server";

import { revalidatePath } from "next/cache";
import { recordAudit } from "@/lib/audit";
import { getStore } from "@/lib/db";
import { ISSUE_STATUSES, parseIssueId, setIssueStatus } from "@/lib/issues";
import { requireAdmin } from "@/lib/session";
import type { IssueStatus } from "@/lib/types";

const ACTIONS: Record<IssueStatus, string> = { resolved: "issue.resolved", ignored: "issue.ignored", open: "issue.reopened" };

export async function changeIssueStatus(formData: FormData) {
  const actor = await requireAdmin();
  const id = parseIssueId(String(formData.get("id") ?? ""));
  const status = String(formData.get("status") ?? "") as IssueStatus;
  if (!id || !ISSUE_STATUSES.includes(status)) throw new Error("Invalid issue or status");
  const issue = await (await getStore()).issues.findOne({ _id: id }, { projection: { title: 1, status: 1 } });
  await setIssueStatus(id, status);
  if (issue && issue.status !== status) {
    await recordAudit(actor, ACTIONS[status], { type: "issue", id: id.toHexString(), label: issue.title }, `${issue.status} → ${status}`);
  }
  revalidatePath("/issues", "layout");
}
