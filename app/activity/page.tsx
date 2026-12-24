import Link from "next/link";
import { AutoRefresh } from "@/components/AutoRefresh";
import { Time } from "@/components/TimeProvider";
import { Header, StorageError } from "@/components/ui";
import { ACTIVITY_PAGE_SIZE, listAudit } from "@/lib/audit";
import { AUDIT_DAYS } from "@/lib/db";
import { firstParam } from "@/lib/filters";
import type { AuditDoc } from "@/lib/types";

export const dynamic = "force-dynamic";
export const metadata = { title: "Activity" };

const TYPES = [
  { value: "", label: "All" },
  { value: "issue", label: "Issues" },
  { value: "rule", label: "Alert rules" },
  { value: "channel", label: "Alert channels" },
  { value: "session", label: "Sign-ins" },
] as const;

const VERBS: Record<string, string> = {
  "issue.resolved": "resolved issue",
  "issue.ignored": "ignored issue",
  "issue.reopened": "reopened issue",
  "rule.created": "created alert rule",
  "rule.updated": "changed alert rule",
  "rule.enabled": "turned on alert rule",
  "rule.disabled": "turned off alert rule",
  "rule.deleted": "deleted alert rule",
  "channel.created": "added alert channel",
  "channel.updated": "changed alert channel",
  "channel.deleted": "deleted alert channel",
  "channel.tested": "sent a test to channel",
  "session.signed_in": "signed in",
};

export default async function ActivityPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const type = TYPES.find((t) => t.value === firstParam(sp.type))?.value ?? "";
  const beforeParam = Number(firstParam(sp.before));
  const before = Number.isFinite(beforeParam) && beforeParam > 0 ? new Date(beforeParam) : undefined;

  let data: Awaited<ReturnType<typeof listAudit>> | null = null;
  let loadError: string | null = null;
  try {
    data = await listAudit({ before, action: type || undefined });
  } catch (err) {
    console.error("Failed to load activity:", err);
    loadError = err instanceof Error ? err.message : String(err);
  }

  const href = (params: { type?: string; before?: number }) => {
    const q = new URLSearchParams();
    if (params.type) q.set("type", params.type);
    if (params.before) q.set("before", String(params.before));
    const s = q.toString();
    return s ? `/activity?${s}` : "/activity";
  };

  return (
    <div className="shell">
      <Header current="/activity" />
      <div className="filters card">
        <nav className="tabs tabs-inline" aria-label="Kind of change">
          {TYPES.map((t) => (
            <Link key={t.value} href={href({ type: t.value })} aria-current={t.value === type ? "page" : undefined}>
              {t.label}
            </Link>
          ))}
        </nav>
        <AutoRefresh />
      </div>
      <p className="muted">
        Who resolved issues, changed alerts or signed in, newest first. Kept for {AUDIT_DAYS} days. Names are the ones
        typed at sign-in.
      </p>
      {data ? (
        <section className="card section">
          {data.rows.length ? (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th className="hide-narrow">Time</th>
                    <th>Who</th>
                    <th className="issue-col">What</th>
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((row) => (
                    <ActivityRow key={row._id.toHexString()} row={row} />
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="empty">{before ? "No older activity." : "No activity yet."}</p>
          )}
          {data.more || before ? (
            <div className="pager">
              {before ? <Link href={href({ type })}>Newest</Link> : <span />}
              {data.more ? (
                <Link href={href({ type, before: data.rows.at(-1)!.at.getTime() })}>Older {ACTIVITY_PAGE_SIZE} →</Link>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : (
        <StorageError message={loadError} />
      )}
    </div>
  );
}

function ActivityRow({ row }: { row: AuditDoc & { _id: unknown } }) {
  const target = row.target;
  const targetHref =
    target?.id && target.type === "issue"
      ? `/issues/${target.id}`
      : target?.id && target.type === "rule"
        ? `/alerts/rules/${target.id}`
        : target?.id && target.type === "channel"
          ? `/alerts/channels/${target.id}`
          : undefined;
  return (
    <tr>
      <td className="nowrap muted hide-narrow">{<Time at={row.at} />}</td>
      <td className="nowrap">
        {row.actor.name} <span className={`badge ${row.actor.role === "admin" ? "warn" : "no-data"}`}>{row.actor.role}</span>
      </td>
      <td>
        <span>{VERBS[row.action] ?? row.action}</span>{" "}
        {target?.label ? (
          targetHref ? (
            <Link href={targetHref} className="issue-title">
              {target.label}
            </Link>
          ) : (
            <strong>{target.label}</strong>
          )
        ) : null}
        {row.detail ? <div className="muted issue-meta activity-detail">{row.detail}</div> : null}
        <div className="muted issue-meta show-narrow">{<Time at={row.at} />}</div>
      </td>
    </tr>
  );
}
