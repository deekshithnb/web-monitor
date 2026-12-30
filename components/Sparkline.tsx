/** A small trend line for table rows; nothing when there is no data. */
export function Sparkline({ values, tone = "1", label }: { values: number[]; tone?: string; label: string }) {
  if (values.length < 2 || !values.some((v) => v)) return <span className="muted">—</span>;
  const max = Math.max(...values);
  const points = values.map((v, i) => `${(i / (values.length - 1)) * 100},${18 - (v / max) * 16}`).join(" ");
  return (
    <svg className={`spark tone-${tone}`} viewBox="0 0 100 20" preserveAspectRatio="none" role="img" aria-label={label}>
      <polyline points={points} />
    </svg>
  );
}
