// Types for web-monitor.mjs, for TypeScript projects. Copy both files.

import type { IncomingMessage, ServerResponse } from "node:http";

export type WebMonitorOptions = {
  /** Monitor URL; defaults to WEB_MONITOR_URL. */
  url?: string;
  /** Ingest key; defaults to WEB_MONITOR_KEY. */
  key?: string;
  appId?: string;
  env?: string;
  release?: string;
  /** Share of requests traced, 0–1; defaults to WEB_MONITOR_TRACE_SAMPLE_RATE or 1. */
  traceSampleRate?: number;
  /** Send console.warn / console.error output as log lines; default true. */
  captureConsole?: boolean;
};

export type UpstreamOutcome = { ok: boolean; status?: number; reason?: string; message?: string };
type Attributes = Record<string, string | number | boolean | null | undefined>;

export function startWebMonitor(options?: WebMonitorOptions): boolean;
export function flush(): Promise<void>;

export function requestHandler(): (req: IncomingMessage, res: ServerResponse, next: (err?: unknown) => void) => void;
export function errorHandler(): (err: unknown, req: IncomingMessage, res: ServerResponse, next: (err?: unknown) => void) => void;
export function withRequest<T>(req: IncomingMessage, res: ServerResponse, fn: () => T): T;
export function setRoute(route: string): void;

export function traceUpstream<T>(
  name: string,
  url: string,
  run: (report: (outcome: UpstreamOutcome) => void) => Promise<T>,
): Promise<T>;
export function traceparent(): string | undefined;

export function recordServerError(error: unknown, route?: string, details?: Record<string, unknown>): void;
export const log: Record<"debug" | "info" | "warn" | "error", (message: string, attrs?: Attributes) => void>;
