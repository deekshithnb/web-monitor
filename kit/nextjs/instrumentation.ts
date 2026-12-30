import type { Instrumentation } from "next";

// Web Monitor kit for Next.js. Goes in the project root (or in src/ when the
// app uses a src/ folder), next to the lib/ folder that holds web-monitor/.
// If the project already has an instrumentation.ts, merge these two functions
// into it.

// Next.js internal control-flow errors (redirect, notFound, dynamic bailouts)
// are not failures.
const IGNORED_DIGEST = /^(NEXT_|DYNAMIC_SERVER_USAGE|BAILOUT_TO_CLIENT_SIDE_RENDERING)/;

export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  // Loaded here so the sender and the OpenTelemetry SDK never reach the
  // Edge runtime or the browser bundle.
  const { startWebMonitor } = await import("./lib/web-monitor/server");
  if (!startWebMonitor()) return;
  // Each part starts on its own, so one failing (a missing module, an odd
  // runtime) never stops the others or the site.
  for (const start of [
    async () => (await import("./lib/web-monitor/health")).startHealth(),
    async () => (await import("./lib/web-monitor/tracing")).startTracing(),
    async () => (await import("./lib/web-monitor/responses")).startResponseMetrics(),
  ]) {
    try {
      await start();
    } catch (error) {
      console.warn("Web Monitor: part of server monitoring could not start:", error instanceof Error ? error.message : error);
    }
  }
}

export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const digest = (error as { digest?: unknown } | null)?.digest;
  if (typeof digest === "string" && IGNORED_DIGEST.test(digest)) return;

  const { recordServerError } = await import("./lib/web-monitor/server");
  recordServerError(error, context.routePath || request.path.split("?")[0], {
    kind: "request",
    method: request.method,
    routePath: context.routePath,
    routeType: context.routeType,
    routerKind: context.routerKind,
    renderSource: "renderSource" in context ? context.renderSource : undefined,
  });
};
