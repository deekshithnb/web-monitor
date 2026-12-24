import Link from "next/link";
import { notFound } from "next/navigation";
import { Time } from "@/components/TimeProvider";
import { Header, StorageError } from "@/components/ui";
import { errorTitle, formatCount, formatMs } from "@/lib/format";
import { getTrace, isTraceId, type TraceDetail, type WaterfallRow } from "@/lib/traces";

export const dynamic = "force-dynamic";
export const metadata = { title: "Trace" };

export default async function TracePage({ params }: { params: Promise<{ traceId: string }> }) {
  const { traceId } = await params;
  if (!isTraceId(traceId)) notFound();

  let trace: TraceDetail | null = null;
  let loadError: string | null = null;
  try {
    trace = await getTrace(traceId);
  } catch (err) {
    console.error("Failed to load trace:", err);
    loadError = err instanceof Error ? err.message : String(err);
  }
  if (!trace && !loadError) notFound();

  return (
    <div className="shell">
      <Header current="/traces" />
      <p>
        <Link href="/traces">← All traces</Link>
      </p>
      {trace ? <TraceView t={trace} /> : <StorageError message={loadError} />}
    </div>
  );
}

function TraceView({ t }: { t: TraceDetail }) {
  const root = t.root;
  const failed = root ? !root.ok || (root.httpStatus ?? 0) >= 500 : false;
  return (
    <>
      <section className="card issue-head">
        <div className="issue-head-main">
          <h2 className="issue-heading">{root?.name ?? "Trace"}</h2>
          <div className="muted issue-meta">
            {root ? (
              <span className={`badge ${failed ? "poor" : "good"}`}>{root.httpStatus ?? (root.ok ? "ok" : "error")}</span>
            ) : null}
            {root ? <span>{root.app}</span> : null}
            {root ? <span>{root.env}</span> : null}
            {root?.release ? <span>release {root.release}</span> : null}
            <code>{t.traceId}</code>
          </div>
        </div>
      </section>

      <section className="grid" aria-label="Summary">
        <Fact label="Duration" value={formatMs(t.durationMs)} />
        <Fact label="Spans" value={formatCount(t.spans)} />
        <Fact label="Errors" value={formatCount(t.errors.length)} />
        <Fact label="Logs" value={formatCount(t.logs.length)} />
        <Fact label="Started" value={t.start ? <Time at={t.start} /> : "—"} />
      </section>

      {t.rows.length ? (
        <section className="card section">
          <h2>Timeline</h2>
          {t.truncated ? <p className="muted">Showing the first 1,000 spans.</p> : null}
          <div className="waterfall" role="list">
            <div className="waterfall-scale muted" aria-hidden="true">
              <span>0 ms</span>
              <span>{formatMs(t.durationMs / 2)}</span>
              <span>{formatMs(t.durationMs)}</span>
            </div>
            {t.rows.map((row) => (
              <SpanRow key={row.span.spanId} row={row} />
            ))}
          </div>
        </section>
      ) : null}

      {t.errors.length ? (
        <section className="card section">
          <h2>Errors in this trace</h2>
          <ul className="plain-list">
            {t.errors.map((e, i) => (
              <li key={i}>
                <span className="muted nowrap">{<Time at={e.ts} />}</span>{" "}
                {e.issueId ? (
                  <Link href={`/issues/${e.issueId}`}>{errorTitle(e.name, e.message)}</Link>
                ) : (
                  errorTitle(e.name, e.message)
                )}
                <span className="muted"> · {e.source}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {t.logs.length ? (
        <section className="card section">
          <h2>Logs in this trace</h2>
          <ul className="plain-list">
            {t.logs.map((l, i) => (
              <li key={i}>
                <span className="muted nowrap">{<Time at={l.ts} />}</span>{" "}
                <span className={`badge level-${l.level}`}>{l.level}</span> {l.message}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}

function SpanRow({ row }: { row: WaterfallRow }) {
  const { span } = row;
  const failed = !span.ok || (span.httpStatus ?? 0) >= 500;
  const attrs = Object.entries(span.attrs ?? {});
  return (
    <details className="span-row" role="listitem">
      <summary>
        <span className="span-name" style={{ paddingLeft: `${Math.min(row.depth, 12) * 14}px` }} title={span.name}>
          {span.name}
        </span>
        <span className="span-track">
          <span
            className={`span-bar${failed ? " failed" : ""}${span.upstream ? " upstream" : ""}`}
            style={{ left: `${row.offsetPct}%`, width: `${row.widthPct}%` }}
          />
        </span>
        <span className="span-duration">{formatMs(span.durationMs)}</span>
      </summary>
      <dl className="kv">
        <div>
          <dt>Kind</dt>
          <dd>{span.kind}</dd>
        </div>
        <div>
          <dt>Starts at</dt>
          <dd>+{formatMs(row.offsetMs)}</dd>
        </div>
        {span.httpStatus ? (
          <div>
            <dt>HTTP status</dt>
            <dd>{span.httpStatus}</dd>
          </div>
        ) : null}
        <div>
          <dt>Status</dt>
          <dd>{failed ? "failed" : "ok"}</dd>
        </div>
        {attrs.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{typeof v === "object" ? JSON.stringify(v) : String(v)}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="card">
      <div className="stat-label">{label}</div>
      <div className="fact-value">{value}</div>
    </div>
  );
}
