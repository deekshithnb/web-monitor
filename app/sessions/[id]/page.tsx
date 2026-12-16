import Link from "next/link";
import { notFound } from "next/navigation";
import { Timeline } from "@/components/Timeline";
import { FactCard, Header, StorageError } from "@/components/ui";
import { RANGES, parseFilters } from "@/lib/filters";
import { formatCount, formatDuration, formatTime } from "@/lib/format";
import { getSession, SESSION_ID, sessionsHref, type SessionDetail } from "@/lib/sessions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Session" };

export default async function SessionPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const id = decodeURIComponent((await params).id);
  if (!SESSION_ID.test(id)) notFound();
  // The session fixes the environment and release; only the range applies.
  const sp = await searchParams;
  const filters = parseFilters({ range: sp.range ?? "14d" });

  let detail: SessionDetail | null = null;
  let loadError: string | null = null;
  try {
    detail = await getSession(id, filters);
  } catch (err) {
    console.error("Failed to load session:", err);
    loadError = err instanceof Error ? err.message : String(err);
  }
  if (!detail && !loadError) notFound();

  return (
    <div className="shell">
      <Header current="/sessions" />
      <p>
        <Link href={sessionsHref({ filters, show: "all", q: "", page: 1 })}>← All sessions</Link>
      </p>
      {detail ? <SessionView d={detail} range={filters.range} /> : <StorageError message={loadError} />}
    </div>
  );
}

function SessionView({ d, range }: { d: SessionDetail; range: keyof typeof RANGES }) {
  return (
    <>
      <section className="card issue-head">
        <div className="issue-head-main">
          <h2 className="issue-heading">Session from {formatTime(d.start)}</h2>
          <div className="muted issue-meta">
            <span>{d.app}</span>
            <span>{d.env}</span>
            {d.release ? <span>release {d.release}</span> : null}
            {d.browser ? <span>{d.browser}</span> : null}
            {d.os ? <span>{d.os}</span> : null}
            <span className="mono">{d.id.slice(0, 12)}</span>
          </div>
        </div>
      </section>

      <section className="grid" aria-label="Summary">
        <FactCard label="Length" value={formatDuration(d.end.getTime() - d.start.getTime())} />
        <FactCard label="Pages" value={formatCount(d.pages)} />
        <FactCard label="Clicks" value={formatCount(d.clicks)} />
        <FactCard label="Errors" value={formatCount(d.errors)} />
      </section>

      <section className="card section">
        <h2>
          Timeline <span className="muted">times from the first step</span>
        </h2>
        <Timeline items={d.items} origin={d.start} />
        {d.truncated ? (
          <p className="muted">Only the first {formatCount(d.items.length)} steps are shown.</p>
        ) : null}
        {range !== "14d" ? (
          <p className="muted">
            Showing {RANGES[range].label.toLowerCase()}. <Link href="?range=14d">Show the last 14 days</Link>
          </p>
        ) : null}
      </section>
    </>
  );
}
