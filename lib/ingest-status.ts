import { getStore } from "./db";

// What the ingest endpoint has been answering, for the Overview's data-flow
// check: when a site's server route last delivered data, and refusals such
// as a missing or wrong ingest key. Counts are kept in memory and written at
// most every 30 seconds per outcome, so refused requests (which anyone can
// send) never cost a database write each.

export const INGEST_OUTCOMES = [
  "accepted-site",
  "accepted-direct",
  "no-key",
  "wrong-key",
  "too-large",
  "bad-json",
  // Package 2.0+ server metrics: a retried batch already applied, names
  // folded into "(other)" by the per-project limits, unusable items, and
  // items for a feature turned off with MONITOR_FEATURES_OFF.
  "duplicate-batch",
  "limited-names",
  "invalid-items",
  "feature-off",
] as const;
export type IngestOutcome = (typeof INGEST_OUTCOMES)[number];

export type IngestStatusDoc = { _id: IngestOutcome; count: number; lastAt: Date };

const FLUSH_MS = 30_000;

const pending = new Map<IngestOutcome, { count: number; lastAt: Date }>();
const lastFlush = new Map<IngestOutcome, number>();
const writing = new Set<Promise<void>>();

/** Counts an ingest answer (or `by` items); writes the outcome's pending count when its last write is old enough. */
export function noteIngest(outcome: IngestOutcome, now = new Date(), by = 1) {
  if (by <= 0) return;
  const p = pending.get(outcome) ?? { count: 0, lastAt: now };
  p.count += by;
  p.lastAt = now;
  pending.set(outcome, p);
  if (now.getTime() - (lastFlush.get(outcome) ?? 0) < FLUSH_MS) return;
  lastFlush.set(outcome, now.getTime());
  const write = flushOutcome(outcome)
    .catch((err) => console.error("Failed to record ingest status:", err instanceof Error ? err.message : err))
    .finally(() => writing.delete(write));
  writing.add(write);
}

async function flushOutcome(outcome: IngestOutcome) {
  const p = pending.get(outcome);
  if (!p) return;
  pending.delete(outcome);
  const s = await getStore();
  await s.ingestStatus.updateOne({ _id: outcome }, { $inc: { count: p.count }, $max: { lastAt: p.lastAt } }, { upsert: true });
}

/** Writes every pending count now and waits for writes already under way; for tests and shutdown. */
export async function flushIngestNotes() {
  await Promise.all([...writing, ...[...pending.keys()].map(flushOutcome)]);
  lastFlush.clear();
}

/** Stored counts plus this server's counts not written yet. */
export async function getIngestStatus(): Promise<Partial<Record<IngestOutcome, { count: number; lastAt: Date }>>> {
  const s = await getStore();
  const docs = await s.ingestStatus.find({}).toArray();
  const out: Partial<Record<IngestOutcome, { count: number; lastAt: Date }>> = Object.fromEntries(
    docs.map((d) => [d._id, { count: d.count, lastAt: d.lastAt }]),
  );
  for (const [outcome, p] of pending) {
    const stored = out[outcome];
    out[outcome] = { count: (stored?.count ?? 0) + p.count, lastAt: stored && stored.lastAt > p.lastAt ? stored.lastAt : p.lastAt };
  }
  return out;
}
