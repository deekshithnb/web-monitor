import { WebMonitorLoader } from "./WebMonitorLoader";
import { webMonitorSettings } from "./settings";

// Web Monitor kit for Next.js: the browser script. Render it once, in the
// root layout. It loads /api/web-monitor/monitor.js and sends through
// /api/web-monitor/ingest, both routes of this site that the kit adds.
// Nothing renders when WEB_MONITOR_URL is not set. The settings are read
// here, on the server; WebMonitorLoader adds the script in the browser.

type Props = {
  /**
   * "required": the script collects but sends nothing until the site calls
   * window.WebMonitor.setConsent(true) from its consent banner.
   */
  consent?: "required";
  /** Share of page loads that send performance data, 0–1. Errors are always sent. */
  sampleRate?: number;
  /** Comma-separated error messages to drop; "/…/" entries are regular expressions. */
  ignoreErrors?: string;
  /** Comma-separated script or request URLs whose errors and timings are dropped. */
  ignoreUrls?: string;
  /** false: no traceparent header on the site's own fetch/XHR calls. */
  traceRequests?: boolean;
  /** Other origins that accept a traceparent header (their CORS must allow it), e.g. ["https://api.example.com"]. */
  traceOrigins?: string[];
  /** For sites whose CSP uses nonces. */
  nonce?: string;
};

export function WebMonitorScript({
  consent,
  sampleRate,
  ignoreErrors,
  ignoreUrls,
  traceRequests,
  traceOrigins,
  nonce,
}: Props) {
  const { url, appId, env, release } = webMonitorSettings();
  if (!url || !appId) return null;
  return (
    <WebMonitorLoader
      nonce={nonce}
      attributes={{
        "data-endpoint": "/api/web-monitor/ingest",
        "data-app-id": appId,
        "data-env": env,
        "data-release": release,
        "data-consent": consent,
        "data-sample-rate": sampleRate === undefined ? undefined : String(sampleRate),
        "data-ignore-errors": ignoreErrors,
        "data-ignore-urls": ignoreUrls,
        "data-trace-requests": traceRequests === false ? "false" : undefined,
        "data-trace-origins": traceOrigins?.length ? traceOrigins.join(",") : undefined,
      }}
    />
  );
}
