import Link from "next/link";
import { formatOffset } from "@/lib/format";
import type { TimelineItem } from "@/lib/sessions";

const KIND_LABEL: Record<TimelineItem["kind"], string> = {
  page: "Page",
  click: "Click",
  request: "Request",
  vital: "Slow",
  error: "Error",
};

/**
 * A session's steps in time order. `origin` is the time offsets are counted
 * from. A link to "#<key>" scrolls to a step and highlights it.
 */
export function Timeline({ items, origin }: { items: TimelineItem[]; origin: Date }) {
  return (
    <ol className="timeline">
      {items.map((item) => (
        <li
          key={item.key}
          id={item.key}
          className={`timeline-item kind-${item.kind}${item.bad ? " bad" : ""}`}
        >
          <span className="timeline-time muted">{formatOffset(item.ts.getTime() - origin.getTime())}</span>
          <span className={`badge timeline-kind ${item.kind === "error" ? "poor" : item.bad ? "warn" : "no-data"}`}>
            {KIND_LABEL[item.kind]}
          </span>
          <span className="timeline-body">
            {item.issueId ? (
              <Link href={`/issues/${item.issueId}`}>{item.title}</Link>
            ) : (
              <span className={item.kind === "page" ? "timeline-page" : undefined}>{item.title}</span>
            )}
            {item.detail || (item.kind !== "page" && item.route) || item.traceId ? (
              <span className="muted timeline-detail">
                {[item.detail, item.kind !== "page" ? item.route : undefined].filter(Boolean).join(" · ")}
                {item.traceId ? (
                  <>
                    {" · "}
                    <Link href={`/traces/${item.traceId}`}>trace</Link>
                  </>
                ) : null}
              </span>
            ) : null}
          </span>
        </li>
      ))}
    </ol>
  );
}
