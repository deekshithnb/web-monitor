import Link from "next/link";
import { notFound } from "next/navigation";
import { BarChart, Breakdown, FactCard, Header, StorageError } from "@/components/ui";
import { parseFilters, RANGES, type Filters } from "@/lib/filters";
import { errorTitle, formatBucket, formatCount, formatTime } from "@/lib/format";
import { lastIssueChange } from "@/lib/audit";
import { getIssue, parseIssueId } from "@/lib/issues";
import { canEdit } from "@/lib/session";
import { Timeline } from "@/components/Timeline";
import { errorAnchor, sessionHref, type TimelineItem } from "@/lib/sessions";
import type { ResolvedStack } from "@/lib/sourcemaps";
import type { AuditDoc, ErrorDoc, IssueStatus } from "@/lib/types";
import { changeIssueStatus } from "../actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Issue" };

type Detail = NonNullable<Awaited<ReturnType<typeof getIssue>>>;

const ACTIONS: Record<IssueStatus, { status: IssueStatus; label: string }[]> = {
  open: [
    { status: "resolved", label: "Resolve" },
    { status: "ignored", label: "Ignore" },
  ],
  resolved: [{ status: "open", label: "Reopen" }],
  ignored: [{ status: "open", label: "Stop ignoring" }],
};

export default async function IssuePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const id = parseIssueId((await params).id);
  if (!id) notFound();
  // The issue fixes the environment; only the time range applies here.
  const filters = parseFilters({ ...(await searchParams), env: "all" });

  let detail: Detail | null = null;
  let lastChange: AuditDoc | null = null;
  let loadError: string | null = null;
  const editable = await canEdit();
  try {
    [detail, lastChange] = await Promise.all([getIssue(id, filters), lastIssueChange(id.toHexString())]);
  } catch (err) {
    console.error("Failed to load issue:", err);
    loadError = err instanceof Error ? err.message : String(err);
  }
  if (!detail && !loadError) notFound();

  return (
    <div className="shell">
      <Header current="/issues" />
      <p>
        <Link href={`/issues?range=${filters.range}`}>← All issues</Link>
      </p>
      {detail ? (
        <IssueDetail d={detail} filters={filters} editable={editable} lastChange={lastChange} />
      ) : (
        <StorageError message={loadError} />
      )}
    </div>
  );
}

const CHANGE_VERBS: Record<string, string> = {
  "issue.resolved": "Resolved",
  "issue.ignored": "Ignored",
  "issue.reopened": "Reopened",
};

function IssueDetail({
  d,
  filters,
  editable,
  lastChange,
}: {
  d: Detail;
  filters: Filters;
  editable: boolean;
  lastChange: AuditDoc | null;
}) {
  const { issue } = d;
  return (
    <>
      <section className="card issue-head">
        <div className="issue-head-main">
          <h2 className="issue-heading">{issue.title}</h2>
          <div className="muted issue-meta">
            <span className={`badge status-${issue.status}`}>{issue.status}</span>
            <span className="badge no-data">{issue.source}</span>
            <span>{issue.app}</span>
            <span>{issue.env}</span>
            {issue.lastRoute ? <span>{issue.lastRoute}</span> : null}
            {lastChange ? (
              <span>
                {CHANGE_VERBS[lastChange.action] ?? "Changed"} by {lastChange.actor.name} · {formatTime(lastChange.at)}
              </span>
            ) : null}
          </div>
        </div>
        {editable ? (
          <div className="actions">
            {ACTIONS[issue.status].map((a) => (
              <form key={a.status} action={changeIssueStatus}>
                <input type="hidden" name="id" value={issue.id} />
                <input type="hidden" name="status" value={a.status} />
                <button type="submit" className={a.status === "open" ? undefined : "secondary"}>
                  {a.label}
                </button>
              </form>
            ))}
          </div>
        ) : null}
      </section>

      <section className="grid" aria-label="Summary">
        <FactCard label="Events in range" value={formatCount(d.inRange)} />
        <FactCard label="Events all time" value={formatCount(issue.count)} />
        {issue.source === "browser" ? <FactCard label="Sessions affected" value={formatCount(d.sessions)} /> : null}
        <FactCard label="First seen" value={formatTime(issue.firstSeen)} />
        <FactCard label="Last seen" value={formatTime(issue.lastSeen)} />
        <FactCard label="Last release" value={issue.lastRelease ?? "—"} />
      </section>

      <section className="card section">
        <div className="section-head">
          <h2>Occurrences</h2>
          <form method="get" className="filters">
            <select name="range" defaultValue={filters.range} aria-label="Time range">
              {Object.entries(RANGES).map(([key, r]) => (
                <option key={key} value={key}>
                  {r.label}
                </option>
              ))}
            </select>
            <button type="submit">Apply</button>
          </form>
        </div>
        <BarChart buckets={d.chart} label="Occurrences over time" formatBucket={formatBucket(filters.range)} />
      </section>

      <section className="grid breakdowns" aria-label="Affected">
        <Breakdown title="Routes" rows={d.routes} total={d.inRange} />
        {issue.source === "browser" ? (
          <>
            <Breakdown title="Browsers" rows={d.browsers} total={d.inRange} />
            <Breakdown title="Operating systems" rows={d.os} total={d.inRange} />
          </>
        ) : null}
        <Breakdown title="Releases" rows={d.releases} total={d.inRange} />
      </section>

      <section className="card section">
        <h2>Recent occurrences</h2>
        {d.recent.length ? (
          d.recent.map((e, i) => <Occurrence key={i} e={e} open={i === 0} />)
        ) : (
          <p className="empty">No occurrences in this time range. Older ones are deleted after the retention period.</p>
        )}
      </section>
    </>
  );
}

const DETAIL_FIELDS = ["digest", "method", "routeType", "renderSource", "filename", "line"] as const;

type OccurrenceData = ErrorDoc & { resolved: ResolvedStack | null; before: TimelineItem[] };

function Occurrence({ e, open }: { e: OccurrenceData; open: boolean }) {
  const breadcrumbs = Array.isArray(e.data?.breadcrumbs) ? (e.data.breadcrumbs as unknown[]).map(String) : [];
  const details = DETAIL_FIELDS.filter((k) => e.data?.[k] !== undefined && e.data?.[k] !== null).map(
    (k) => [k, String(e.data?.[k])] as const,
  );
  const context = [e.route, e.browser, e.os, e.release ? `release ${e.release}` : undefined, e.kind].filter(Boolean);

  return (
    <details className="occurrence" open={open}>
      <summary>
        <span className="nowrap muted">{formatTime(e.ts)}</span> <span>{context.join(" · ")}</span>
      </summary>
      <div className="occurrence-body">
        <p>
          <strong>{errorTitle(e.name, e.message)}</strong>
        </p>
        {e.before.length ? (
          <>
            <h3>Before this error</h3>
            <Timeline
              items={[...e.before, { ts: e.ts, kind: "error", title: "This error", bad: true, key: `this-${errorAnchor(e)}` }]}
              origin={e.ts}
            />
          </>
        ) : null}
        {e.sessionId ? (
          <p>
            {/* A full page load, so the browser scrolls to and highlights the error (:target). */}
            <a href={sessionHref(e.sessionId, undefined, errorAnchor(e))}>Open the session</a>
          </p>
        ) : null}
        {e.stack ? (
          <Stack stack={e.stack} resolved={e.resolved} release={e.release} />
        ) : (
          <p className="muted">No stack trace was sent with this error.</p>
        )}
        {details.length ? (
          <dl className="kv">
            {details.map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        ) : null}
        {e.traceId ? (
          <p>
            <Link href={`/traces/${e.traceId}`}>Open the request trace</Link>
          </p>
        ) : null}
        {/* Breadcrumbs travel inside the error, so they also cover sessions whose steps were not stored. */}
        {breadcrumbs.length && !e.before.length ? (
          <>
            <h3>Breadcrumbs</h3>
            <pre>{breadcrumbs.join("\n")}</pre>
          </>
        ) : null}
      </div>
    </details>
  );
}

// The original stack when source maps were uploaded for the error's
// release, with the minified one kept underneath.
function Stack({ stack, resolved, release }: { stack: string; resolved: ResolvedStack | null; release?: string }) {
  if (!resolved?.mapped) {
    return (
      <>
        <pre>{stack}</pre>
        {resolved?.missing.length ? (
          <p className="muted stack-hint">
            No source map for {release ? `release ${release}` : "these scripts"}, so this stack shows minified
            code. Upload maps from the build with <code>upload-sourcemaps</code> (see the kit README).
          </p>
        ) : null}
      </>
    );
  }
  const frames = resolved.frames.filter((f) => f.url);
  const top = frames.find((f) => f.original && !f.original.library && f.original.context);
  return (
    <>
      {top?.original?.context ? <CodeContext position={top.original} /> : null}
      <ol className="stack-frames">
        {frames.map((f, i) =>
          f.original ? (
            <li key={i} className={f.original.library ? "muted" : undefined}>
              {f.original.functionName ? (
                <span className="stack-fn">{f.original.functionName}</span>
              ) : (
                <span className="muted" title="Name in the minified code">
                  {f.fn ?? "(anonymous)"}
                </span>
              )}{" "}
              <code>
                {f.original.source}:{f.original.line}:{f.original.column}
              </code>
            </li>
          ) : (
            <li key={i} className="muted">
              <code>{f.raw.trim()}</code>
            </li>
          ),
        )}
      </ol>
      <details className="minified">
        <summary className="muted">Minified stack</summary>
        <pre>{stack}</pre>
      </details>
      {resolved.missing.length ? (
        <p className="muted stack-hint">No source map for: {resolved.missing.join(", ")}</p>
      ) : null}
    </>
  );
}

function CodeContext({ position }: { position: NonNullable<ResolvedStack["frames"][number]["original"]> }) {
  const { context, source, line } = position;
  if (!context) return null;
  return (
    <figure className="code-context">
      <figcaption>
        <code>
          {source}:{line}
        </code>
      </figcaption>
      <pre>
        {context.lines.map((text, i) => {
          const n = context.first + i;
          return (
            <span key={n} className={n === line ? "code-line current" : "code-line"}>
              <span className="code-line-no">{n}</span>
              {text || " "}
              {"\n"}
            </span>
          );
        })}
      </pre>
    </figure>
  );
}
