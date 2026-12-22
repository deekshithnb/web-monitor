import { formatMs } from "@/lib/format";
import { percent } from "@/lib/releases";

/** A release value with its change from the previous release (▲ worse / ▼ better, for rates and timings). */
export function Delta({ now, before, unit }: { now: number | null; before: number | null; unit: "rate" | "per100" | "ms" | "cls" }) {
  if (now === null) return <span className="muted">—</span>;
  const fmt = (v: number) =>
    unit === "rate" ? percent(v) : unit === "per100" ? (v * 100).toFixed(1) : unit === "cls" ? v.toFixed(3) : formatMs(v);
  const show = fmt(now);
  if (before === null || before === 0) return <>{show}</>;
  const change = (now - before) / before;
  if (Math.abs(change) < 0.1) return <>{show}</>;
  return (
    <>
      {show}{" "}
      <span className={change > 0 ? "delta-up" : "delta-down"} title={`Before: ${fmt(before)}`}>
        {change > 0 ? "▲" : "▼"} {Math.round(Math.abs(change) * 100)}%
      </span>
    </>
  );
}
