import { formatMs } from "@/lib/format";

// Value formatting shared by the server panels and the client charts.

export type Unit = "count" | "ms" | "cls";

export function formatValue(unit: Unit, v: number | null) {
  if (v === null) return "—";
  if (unit === "ms") return formatMs(v);
  if (unit === "cls") return v.toFixed(3);
  return v >= 10_000 ? `${(v / 1000).toFixed(v >= 100_000 ? 0 : 1)}k` : String(Math.round(v * 10) / 10);
}
