"use server";

import { revalidatePath } from "next/cache";
import { ISSUE_STATUSES, parseIssueId, setIssueStatus } from "@/lib/issues";
import { requireSession } from "@/lib/session";
import type { IssueStatus } from "@/lib/types";

export async function changeIssueStatus(formData: FormData) {
  await requireSession();
  const id = parseIssueId(String(formData.get("id") ?? ""));
  const status = String(formData.get("status") ?? "") as IssueStatus;
  if (!id || !ISSUE_STATUSES.includes(status)) throw new Error("Invalid issue or status");
  await setIssueStatus(id, status);
  revalidatePath("/issues", "layout");
}
