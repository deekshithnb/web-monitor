import { formatMs, formatPercent } from "@/lib/format";
import type { Issue } from "@/lib/diagnosis";

// "What's slowing this down": each problem in plain words, why it happens
// (a bar of where a slow visit's time goes) and what to change.

const RATING_LABEL = { warn: "Needs work", poor: "Poor" } as const;

/** Text with `code` spans, as the diagnosis writes element names and settings. */
function Rich({ text }: { text: string }) {
  return (
    <>
      {text.split(/(`[^`]+`)/).map((part, i) =>
        part.startsWith("`") && part.endsWith("`") && part.length > 2 ? <code key={i}>{part.slice(1, -1)}</code> : part,
      )}
    </>
  );
}

export function Diagnosis({ issues, scope }: { issues: Issue[]; scope: string }) {
  return (
    <section className="card section diagnosis" id="diagnosis">
      <h2>
        What&apos;s slowing {scope} down <span className="muted">and how to fix it</span>
      </h2>
      {issues.length ? (
        <ol className="diag-list">
          {issues.map((issue) => (
            <li key={issue.vital} className="diag-issue">
              <div className="diag-head">
                <span className={`badge ${issue.rating}`}>{RATING_LABEL[issue.rating]}</span>
                <strong>{issue.title}</strong>
                <span className="muted">
                  {issue.vital === "JS" ? "" : `${issue.vital} · `}
                  {issue.figure}
                  {issue.affected ? ` · ${formatPercent(issue.affected)} of visits are slower than good` : ""}
                </span>
              </div>
              <p className="diag-meaning">{issue.meaning}</p>
              {issue.cause ? (
                <div className="diag-why">
                  <div className="stat-label">Why</div>
                  <p>
                    <Rich text={issue.cause} />
                  </p>
                  {issue.parts && issue.parts.length > 1 ? <PartsBar parts={issue.parts} /> : null}
                </div>
              ) : null}
              <div className="diag-fix">
                <div className="stat-label">How to fix it</div>
                <ul>
                  {issue.fixes.map((fix) => (
                    <li key={fix}>
                      <Rich text={fix} />
                    </li>
                  ))}
                </ul>
              </div>
              {issue.note ? <p className="muted diag-note">{issue.note}</p> : null}
            </li>
          ))}
        </ol>
      ) : (
        <p className="empty">Nothing to fix: every measured vital is in the good range for most visits.</p>
      )}
    </section>
  );
}

/** Where a slow visit's time goes, as one bar with a legend. */
function PartsBar({ parts }: { parts: Issue["parts"] & {} }) {
  const total = parts.reduce((a, p) => a + p.ms, 0);
  return (
    <figure className="diag-parts">
      <div className="diag-bar" role="img" aria-label={parts.map((p) => `${p.label} ${formatMs(p.ms)}`).join(", ")}>
        {parts.map((p, i) => (
          <span key={p.key} className={`diag-part tone-${i + 1}`} style={{ width: `${(p.ms / total) * 100}%` }} title={`${p.label}: ${formatMs(p.ms)}`} />
        ))}
      </div>
      <figcaption className="diag-legend">
        {parts.map((p, i) => (
          <span key={p.key}>
            <i className={`diag-dot tone-${i + 1}`} aria-hidden="true" />
            {p.label} <strong className="num">{formatMs(p.ms)}</strong>
          </span>
        ))}
      </figcaption>
    </figure>
  );
}
