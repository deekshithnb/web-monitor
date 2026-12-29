import type { Overview } from "./overview";

// Web vital thresholds, and the Overview's health score with what lowered it.

export const THRESHOLDS = {
  LCP: [2500, 4000],
  CLS: [0.1, 0.25],
  INP: [200, 500],
  FCP: [1800, 3000],
  TTFB: [800, 1800],
} as const;

export type VitalName = keyof typeof THRESHOLDS;
export const VITAL_NAMES = Object.keys(THRESHOLDS) as VitalName[];

const PENALTY = { warn: { LCP: 12, CLS: 10, INP: 12 }, poor: { LCP: 25, CLS: 20, INP: 25 } } as const;

const VITAL_DEDUCTION: Record<"LCP" | "CLS" | "INP", string> = {
  LCP: "main content late",
  CLS: "page jumps while loading",
  INP: "slow response to clicks",
};

/** One reason the health score is below 100: `points` taken off, worst first. */
export type Deduction = { label: string; points: number; rating: "warn" | "poor" };

/** The health score (0–100) and what lowered it, so the Overview can say why. */
export function healthBreakdown(o: Overview) {
  const deductions: Deduction[] = [];
  const take = (label: string, points: number, poorFrom: number) => {
    if (points > 0) deductions.push({ label, points, rating: points >= poorFrom ? "poor" : "warn" });
  };
  for (const name of ["LCP", "CLS", "INP"] as const) {
    const { rating } = o.vitals[name];
    if (rating === "warn" || rating === "poor") deductions.push({ label: VITAL_DEDUCTION[name], points: PENALTY[rating][name], rating });
  }
  if (o.blockingMs > 200) take("JavaScript blocking the page", Math.min(15, Math.floor(o.blockingMs / 100) * 3), 15);
  take("browser errors", Math.min(20, o.errorsBySource.browser * 4), 20);
  take("failed browser requests", Math.min(10, o.failedNetworkCount * 2), 10);
  take("server errors", Math.min(15, o.errorsBySource.server * 3), 15);
  take("failed upstream calls", Math.min(10, o.upstreamFailures * 2), 10);
  deductions.sort((a, b) => b.points - a.points);
  return { score: Math.max(0, 100 - deductions.reduce((a, d) => a + d.points, 0)), deductions };
}

export const healthScore = (o: Overview) => healthBreakdown(o).score;
