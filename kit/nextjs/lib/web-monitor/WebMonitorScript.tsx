import Script from "next/script";

// Web Monitor kit for Next.js: the browser script. Render it once, in the
// root layout. It loads /api/web-monitor/monitor.js (rewritten to the
// monitor in next.config) and sends through /api/web-monitor/ingest.
// Nothing renders when NEXT_PUBLIC_WEB_MONITOR_APP_ID is empty.

type Props = {
  /**
   * "required": the script collects but sends nothing until the site calls
   * window.WebMonitor.setConsent(true) from its consent banner.
   */
  consent?: "required";
  /** Share of sessions that send performance data and clicks, 0–1. */
  sampleRate?: number;
  /** Comma-separated error messages to drop; "/…/" entries are regular expressions. */
  ignoreErrors?: string;
  /** Comma-separated script or request URLs whose errors and timings are dropped. */
  ignoreUrls?: string;
  /** false: no session id and no clicks. */
  sessions?: boolean;
  /** false: clicks record the element only, not its label. */
  clickText?: boolean;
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
  sessions,
  clickText,
  traceRequests,
  traceOrigins,
  nonce,
}: Props) {
  const appId = process.env.NEXT_PUBLIC_WEB_MONITOR_APP_ID;
  if (!appId) return null;
  return (
    <Script
      id="web-monitor"
      src="/api/web-monitor/monitor.js"
      strategy="afterInteractive"
      nonce={nonce}
      data-endpoint="/api/web-monitor/ingest"
      data-app-id={appId}
      data-env={process.env.NEXT_PUBLIC_WEB_MONITOR_ENV || process.env.NODE_ENV}
      data-release={process.env.NEXT_PUBLIC_WEB_MONITOR_RELEASE || undefined}
      data-consent={consent}
      data-sample-rate={sampleRate}
      data-ignore-errors={ignoreErrors}
      data-ignore-urls={ignoreUrls}
      data-sessions={sessions === false ? "false" : undefined}
      data-click-text={clickText === false ? "false" : undefined}
      data-trace-requests={traceRequests === false ? "false" : undefined}
      data-trace-origins={traceOrigins?.length ? traceOrigins.join(",") : undefined}
    />
  );
}
