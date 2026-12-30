/**
 * Web Monitor kit for Next.js: server actions by name.
 *
 *   "use server";
 *   export const addToCart = monitorAction("addToCart", async (sku: string, qty: number) => { … });
 *
 * Records each call's duration and outcome: success, a handled failure (the
 * action returns `{ error: "Out of stock" }`, `{ ok: false }` or
 * `{ success: false }` without throwing) or a thrown error. The action's
 * arguments and result are never read beyond that check, and never sent.
 * The wrapper fails open: it returns exactly what the action returns and
 * rethrows exactly what it throws, whatever happens to the monitoring.
 *
 * Next.js carries out redirect(), notFound(), forbidden() and unauthorized()
 * by throwing: a redirect counts as a success (an action that redirects to
 * the thank-you page worked), the others as handled failures. They are
 * rethrown unchanged, so Next.js handles them as before.
 */

import { SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { cleanReason, recordAction } from "./metrics";

export type MonitorActionOptions<R> = {
  /** Whether a returned value is a handled failure. Default: an `error` field, `ok: false` or `success: false`. */
  isFailure?: (result: R) => boolean;
  /**
   * A short reason for a failure or error, e.g. an error code. The default
   * reads `error` (a string, or an object's `code` or `message`) from the
   * result, or the error's name and message. Always cleaned of emails,
   * numbers and tokens and cut to 80 characters before it is kept.
   */
  reason?: (failure: { result?: R; error?: unknown }) => string | undefined;
};

const NAME = /^[A-Za-z][\w.:-]{0,63}$/;

const HTTP_FALLBACK: Record<string, string> = { "404": "Not found", "403": "Forbidden", "401": "Unauthorized" };

/**
 * What a thrown Next.js control-flow error means for the action: "ok" for a
 * redirect, a handled failure for notFound / forbidden / unauthorized, and
 * undefined for a real error. Read from the error's digest.
 */
export function controlFlowOutcome(error: unknown): { outcome: "ok" } | { outcome: "fail"; reason: string } | undefined {
  const digest = (error as { digest?: unknown } | null)?.digest;
  if (typeof digest !== "string") return undefined;
  if (digest.startsWith("NEXT_REDIRECT")) return { outcome: "ok" };
  if (digest.startsWith("NEXT_HTTP_ERROR_FALLBACK")) return { outcome: "fail", reason: HTTP_FALLBACK[digest.split(";")[1] ?? ""] ?? "Not found" };
  if (digest === "NEXT_NOT_FOUND") return { outcome: "fail", reason: "Not found" };
  // Other Next.js signals (dynamic rendering bailouts) are not failures of the action.
  if (/^(NEXT_|DYNAMIC_SERVER_USAGE|BAILOUT_TO_CLIENT_SIDE_RENDERING)/.test(digest)) return { outcome: "ok" };
  return undefined;
}

function defaultIsFailure(result: unknown) {
  if (!result || typeof result !== "object") return false;
  const r = result as { error?: unknown; ok?: unknown; success?: unknown };
  return Boolean(r.error) || r.ok === false || r.success === false;
}

function defaultReason({ result, error }: { result?: unknown; error?: unknown }) {
  if (error !== undefined) {
    if (error instanceof Error) {
      const code = (error as Error & { code?: unknown }).code;
      return typeof code === "string" ? code : `${error.name}: ${error.message}`;
    }
    return "Error";
  }
  const e = (result as { error?: unknown } | null)?.error;
  if (typeof e === "string") return e;
  if (e && typeof e === "object") {
    const { code, message } = e as { code?: unknown; message?: unknown };
    if (typeof code === "string") return code;
    if (typeof message === "string") return message;
  }
  return "Failed";
}

const tracer = trace.getTracer("web-monitor");

export function monitorAction<A extends unknown[], R>(
  name: string,
  action: (...args: A) => Promise<R>,
  options: MonitorActionOptions<R> = {},
): (...args: A) => Promise<R> {
  const label = NAME.test(name) ? name : "unnamed";
  return async (...args: A): Promise<R> => {
    const start = performance.now();
    // A span too, so the action shows inside its request's trace.
    return tracer.startActiveSpan(`action ${label}`, { kind: SpanKind.INTERNAL, attributes: { "web_monitor.action": label } }, async (span) => {
      let result: R;
      try {
        result = await action(...args);
      } catch (error) {
        const flow = safeFlow(error);
        if (flow) finish(label, span, flow.outcome, start, () => (flow.outcome === "fail" ? flow.reason : undefined));
        else finish(label, span, "error", start, () => (options.reason ?? defaultReason)({ error }));
        throw error;
      }
      let failed = false;
      try {
        failed = (options.isFailure ?? defaultIsFailure)(result);
      } catch {
        // A broken isFailure must not affect the action.
      }
      finish(label, span, failed ? "fail" : "ok", start, () => (options.reason ?? defaultReason)({ result }));
      return result;
    });
  };
}

type ActionSpan = { setStatus: (s: { code: SpanStatusCode }) => void; end: () => void };

function finish(label: string, span: ActionSpan, outcome: "ok" | "fail" | "error", start: number, reason: () => string | undefined) {
  try {
    const cleaned = outcome === "ok" ? undefined : cleanReason(safe(reason)) ?? (outcome === "error" ? "Error" : "Failed");
    recordAction(label, outcome, performance.now() - start, cleaned);
    if (outcome !== "ok") span.setStatus({ code: SpanStatusCode.ERROR });
  } catch {
    // Monitoring must never affect the site.
  } finally {
    try {
      span.end();
    } catch {}
  }
}

const safeFlow = (error: unknown) => {
  try {
    return controlFlowOutcome(error);
  } catch {
    return undefined;
  }
};

const safe = (fn: () => string | undefined) => {
  try {
    return fn();
  } catch {
    return undefined;
  }
};
