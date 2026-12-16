import type { Viewer } from "./auth";
import { getStore } from "./db";
import type { AuditDoc } from "./types";

// The activity log: who resolved an issue or changed an alert, and when.
// Names come from the sign-in form, so they say who claimed to be acting;
// shared passwords cannot prove it.

export const ACTIVITY_PAGE_SIZE = 100;

/** Records a change. A failed write is logged and never undoes the change itself. */
export async function recordAudit(actor: Viewer, action: string, target?: AuditDoc["target"], detail?: string) {
  try {
    const s = await getStore();
    await s.audit.insertOne({
      at: new Date(),
      actor: { name: actor.name.slice(0, 60) || "Unnamed", role: actor.role },
      action,
      ...(target ? { target: { ...target, label: target.label?.slice(0, 200) } } : {}),
      ...(detail ? { detail: detail.slice(0, 500) } : {}),
    });
  } catch (err) {
    console.error("Failed to record activity:", err);
  }
}

export async function listAudit({ before, action }: { before?: Date; action?: string }) {
  const s = await getStore();
  const rows = await s.audit
    .find({
      ...(before ? { at: { $lt: before } } : {}),
      ...(action ? { action: { $regex: `^${action.replace(/[^a-z_]/g, "")}\\.` } } : {}),
    })
    .sort({ at: -1 })
    .limit(ACTIVITY_PAGE_SIZE + 1)
    .toArray();
  return { rows: rows.slice(0, ACTIVITY_PAGE_SIZE), more: rows.length > ACTIVITY_PAGE_SIZE };
}

/** The latest status change of an issue, shown on its page ("Resolved by …"). */
export async function lastIssueChange(issueId: string) {
  const s = await getStore();
  return s.audit.findOne({ "target.type": "issue", "target.id": issueId }, { sort: { at: -1 } });
}
