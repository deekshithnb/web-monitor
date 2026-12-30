/**
 * Web Monitor kit for Next.js: server health samples.
 *
 * Every 30–60 seconds (jittered, so instances started together do not sample
 * in step) it reads Node's own figures: memory (RSS, heap used and total),
 * event-loop delay (p50, p99, max, from perf_hooks at 20 ms resolution), CPU
 * share since the last sample, uptime and whether this is the instance's
 * first sample (a cold start). Each sample also carries the monitoring's own
 * figures: items dropped and why, queue size, last send time and size.
 *
 * Serverless-aware: a frozen function's timers do not fire, so a sample is
 * also taken when a request's data is sent, at most every 30 seconds. All of
 * it is a few numbers in memory; nothing blocks a request.
 * WEB_MONITOR_SERVER_HEALTH=false turns it off.
 */

import { cpus } from "node:os";
import { monitorEventLoopDelay, type IntervalHistogram } from "node:perf_hooks";
import { featureOn, takeDropCounts } from "./metrics";
import { setHooks } from "./server";

const MIN_GAP_MS = 30_000;
const MAX_QUEUED = 20;

type HealthState = {
  started: boolean;
  instance: string;
  startedAt: number;
  sampled: number;
  lastAt: number;
  lastCpu: NodeJS.CpuUsage;
  eld?: IntervalHistogram;
  queue: Record<string, unknown>[];
  /** Filled in by server.ts: queue size, last send time and bytes; trace sample rate by tracing.ts. */
  sender: { queued: number; sendMs?: number; bytes?: number; sampleRate: number };
};

const store = globalThis as typeof globalThis & { __webMonitorHealth?: HealthState };

function state(): HealthState {
  store.__webMonitorHealth ??= {
    started: false,
    instance: Math.random().toString(36).slice(2, 10),
    startedAt: Date.now() - process.uptime() * 1000,
    sampled: 0,
    lastAt: 0,
    lastCpu: process.cpuUsage(),
    queue: [],
    sender: { queued: 0, sampleRate: 1 },
  };
  return store.__webMonitorHealth;
}

const ms = (ns: number) => Math.round((ns / 1e6) * 10) / 10;

/** Takes one sample now. Exported for tests and for the sender's per-request path. */
export function sampleHealth(now = Date.now()) {
  try {
    if (!featureOn("health")) return;
    const s = state();
    const mem = process.memoryUsage();
    const cpu = process.cpuUsage(s.lastCpu);
    const elapsed = Math.max(1, now - (s.lastAt || s.startedAt)) * 1000;
    const cores = Math.max(1, cpus().length || 1);
    s.lastCpu = process.cpuUsage();
    const eld = s.eld;
    const sample = {
      kind: "metric.health",
      data: {
        t: now,
        inst: s.instance,
        start: Math.round(s.startedAt),
        cold: s.sampled === 0,
        up: Math.round(process.uptime()),
        rss: mem.rss,
        heap: mem.heapUsed,
        heapTotal: mem.heapTotal,
        eld50: eld ? ms(eld.percentile(50)) : undefined,
        eld99: eld ? ms(eld.percentile(99)) : undefined,
        eldMax: eld ? ms(eld.max) : undefined,
        cpu: Math.min(1, (cpu.user + cpu.system) / (elapsed * cores)),
        drop: takeDropCounts(),
        ...s.sender,
      },
    };
    eld?.reset();
    s.sampled++;
    s.lastAt = now;
    if (s.queue.length >= MAX_QUEUED) s.queue.shift();
    s.queue.push(sample);
  } catch {
    // Monitoring must never affect the site.
  }
}

/** A sample if the last one is old enough: for serverless hosts, where the timer may not run. */
export function maybeSampleHealth(now = Date.now()) {
  const s = store.__webMonitorHealth;
  if (s?.started && now - s.lastAt >= MIN_GAP_MS) sampleHealth(now);
}

/** Starts sampling; call once from instrumentation register(). Returns whether it is on. */
export function startHealth() {
  const s = state();
  if (s.started || !featureOn("health")) return s.started;
  s.started = true;
  try {
    s.eld = monitorEventLoopDelay({ resolution: 20 });
    s.eld.enable();
  } catch {
    // Not available on this runtime: memory and CPU are still sampled.
  }
  sampleHealth();
  // The sender takes the queued samples from globalThis; this adds one when the timer may not have run.
  setHooks({ beforeFlush: () => maybeSampleHealth() });
  const schedule = () => {
    const timer = setTimeout(() => {
      sampleHealth();
      schedule();
    }, 30_000 + Math.random() * 30_000);
    timer.unref?.();
  };
  schedule();
  return true;
}
