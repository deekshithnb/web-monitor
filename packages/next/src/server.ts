// For server code: logs, calls to other services and handled errors, all
// linked to the current request's trace.
export {
  currentTraceparent,
  log,
  recordServerError,
  traceUpstream,
  type UpstreamOutcome,
} from "../../../kit/nextjs/lib/web-monitor/server";
