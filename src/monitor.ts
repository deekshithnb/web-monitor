import {
  onCLS,
  onFCP,
  onINP,
  onLCP,
  onTTFB,
  type MetricWithAttribution,
} from "web-vitals/attribution";

type TelemetryEvent = {
  type: "vital" | "longtask" | "error" | "network" | "pageview";
  appId: string;
  env?: string;
  release?: string;
  host: string;
  url: string;
  ts: number;
  data: Record<string, unknown>;
};

declare global {
  interface Window {
    __WEB_MONITOR_LOADED__?: boolean;
  }
}

// document.currentScript is null when the script is injected after load or
// bundled, so fall back to the first tag that carries our config attributes.
const scriptEl = (document.currentScript ||
  document.querySelector("script[data-endpoint]")) as HTMLScriptElement | null;

// Resolve relative endpoints (e.g. "/web-monitor/ingest") so same-origin
// proxies work and so we can reliably recognise our own requests.
const ENDPOINT = new URL(
  scriptEl?.dataset.endpoint || "http://localhost:4000/ingest",
  location.href,
).href;
const APP_ID = scriptEl?.dataset.appId || "local-app";
const ENV = scriptEl?.dataset.env || undefined;
const RELEASE = scriptEl?.dataset.release || undefined;
// Optional write key for direct (cross-origin) ingest. When the site proxies
// ingest through its own server, the proxy adds the key instead.
const INGEST_KEY = scriptEl?.dataset.key || undefined;

const origFetch = window.fetch.bind(window);
const queue: TelemetryEvent[] = [];
const breadcrumbs: string[] = [];

const isOwnRequest = (target: string) => target.startsWith(ENDPOINT);

const toTarget = (input: RequestInfo | URL): string => {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
};

// Query strings can carry tokens, emails or order ids: never send them.
const withoutQuery = (url: string) => url.split(/[?#]/)[0];

const stringify = (v: unknown): string => {
  if (v instanceof Error) return `${v.name}: ${v.message}`;
  if (typeof v === "object" && v !== null) {
    try {
      return JSON.stringify(v);
    } catch {
      return String(v);
    }
  }
  return String(v);
};

// Name and stack of a thrown Error; the stack lets the dashboard group
// errors and show where they happened.
const errorDetails = (v: unknown) =>
  v instanceof Error
    ? { name: v.name, stack: v.stack?.split("\n").slice(0, 15).join("\n") }
    : {};

// Browser family + major version and OS only, never the full user agent.
const detectBrowser = (ua: string) => {
  const rules: [RegExp, string][] = [
    [/Edg(?:e|A|iOS)?\/(\d+)/, "Edge"],
    [/OPR\/(\d+)/, "Opera"],
    [/SamsungBrowser\/(\d+)/, "Samsung Internet"],
    [/(?:Firefox|FxiOS)\/(\d+)/, "Firefox"],
    [/(?:Chrome|CriOS)\/(\d+)/, "Chrome"],
    [/Version\/(\d+).*Safari/, "Safari"],
  ];
  for (const [re, name] of rules) {
    const m = re.exec(ua);
    if (m) return `${name} ${m[1]}`;
  }
  return "Other";
};

const detectOs = (ua: string) => {
  if (/iPhone|iPad|iPod/.test(ua)) return "iOS";
  if (/Android/.test(ua)) return "Android";
  if (/Windows/.test(ua)) return "Windows";
  if (/CrOS/.test(ua)) return "ChromeOS";
  if (/Mac OS X/.test(ua)) return "macOS";
  if (/Linux/.test(ua)) return "Linux";
  return "Other";
};

const BROWSER_INFO = {
  browser: detectBrowser(navigator.userAgent),
  os: detectOs(navigator.userAgent),
};

const pushBreadcrumb = (msg: string) => {
  breadcrumbs.push(`${new Date().toISOString()} ${msg}`);
  if (breadcrumbs.length > 20) breadcrumbs.shift();
};

const enqueue = (
  type: TelemetryEvent["type"],
  data: Record<string, unknown>,
) => {
  queue.push({
    type,
    appId: APP_ID,
    env: ENV,
    release: RELEASE,
    host: location.host,
    url: location.pathname,
    ts: Date.now(),
    data,
  });
  if (queue.length >= 10) flush();
};

const flush = () => {
  if (!queue.length) return;
  const payload = JSON.stringify({
    key: INGEST_KEY,
    events: queue.splice(0, queue.length),
  });
  // text/plain is a CORS-safelisted type, so cross-origin beacons are sent
  // without a preflight (application/json beacons are rejected by browsers).
  const sent =
    !!navigator.sendBeacon &&
    navigator.sendBeacon(ENDPOINT, new Blob([payload], { type: "text/plain" }));
  if (!sent) {
    origFetch(ENDPOINT, {
      method: "POST",
      body: payload,
      headers: { "Content-Type": "text/plain" },
      keepalive: true,
    }).catch(() => {});
  }
};

const init = () => {
  // 1. Web Vitals + Attribution (for health suggestions)
  const recordVital = (m: MetricWithAttribution) =>
    enqueue("vital", {
      name: m.name,
      value: m.value,
      rating: m.rating,
      attribution: m.attribution,
    });

  onCLS(recordVital);
  onLCP(recordVital);
  onINP(recordVital);
  onFCP(recordVital);
  onTTFB(recordVital);

  // 2. Main-thread Long Tasks (>50ms)
  if (
    "PerformanceObserver" in window &&
    PerformanceObserver.supportedEntryTypes?.includes("longtask")
  ) {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        enqueue("longtask", {
          duration: entry.duration,
          startTime: entry.startTime,
        });
      }
    }).observe({ type: "longtask", buffered: true });
  }

  // 3. Errors & console.error
  window.addEventListener("error", (e) =>
    enqueue("error", {
      ...errorDetails(e.error),
      message: e.message,
      filename: e.filename,
      line: e.lineno,
      ...BROWSER_INFO,
      breadcrumbs: [...breadcrumbs],
    }),
  );

  window.addEventListener("unhandledrejection", (e) =>
    enqueue("error", {
      ...errorDetails(e.reason),
      message: stringify(e.reason),
      kind: "unhandledrejection",
      ...BROWSER_INFO,
      breadcrumbs: [...breadcrumbs],
    }),
  );

  const origError = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    const message = args.map(stringify).join(" ");
    pushBreadcrumb(`console.error: ${message.slice(0, 200)}`);
    enqueue("error", {
      ...errorDetails(args.find((a) => a instanceof Error)),
      message: message.slice(0, 2000),
      kind: "console.error",
      ...BROWSER_INFO,
    });
    origError(...args);
  };

  // 4. Fetch tracing
  window.fetch = async (...args: Parameters<typeof fetch>) => {
    const start = performance.now();
    let fullTarget = "";
    try {
      fullTarget = toTarget(args[0]);
    } catch {}
    const track = !isOwnRequest(fullTarget);
    const target = withoutQuery(fullTarget);
    try {
      const res = await origFetch(...args);
      if (track) {
        enqueue("network", {
          target,
          status: res.status,
          duration: Math.round(performance.now() - start),
        });
      }
      return res;
    } catch (err) {
      if (track) {
        enqueue("network", {
          target,
          error: String(err),
          duration: Math.round(performance.now() - start),
        });
      }
      throw err;
    }
  };

  // 5. XHR tracing
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  const xhrTargets = new WeakMap<XMLHttpRequest, string>();
  XMLHttpRequest.prototype.open = function (
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    ...rest: unknown[]
  ) {
    xhrTargets.set(this, String(url));
    return (origOpen as (...a: unknown[]) => void).call(this, method, url, ...rest);
  } as typeof XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.send = function (this: XMLHttpRequest, body) {
    const fullTarget = xhrTargets.get(this) || "";
    const target = withoutQuery(fullTarget);
    if (!isOwnRequest(fullTarget)) {
      const start = performance.now();
      this.addEventListener("loadend", () => {
        enqueue("network", {
          target,
          ...(this.status
            ? { status: this.status }
            : { error: "XHR failed or aborted" }),
          duration: Math.round(performance.now() - start),
        });
      });
    }
    return origSend.call(this, body);
  };

  // 6. Pageview & SPA route-change tracking
  let lastUrl = "";
  const trackPageview = () => {
    const current = location.pathname + location.search;
    if (current === lastUrl) return;
    lastUrl = current;
    enqueue("pageview", { referrer: document.referrer || null });
  };

  trackPageview();
  window.addEventListener("popstate", trackPageview);
  for (const method of ["pushState", "replaceState"] as const) {
    const orig = history[method].bind(history);
    history[method] = (...args: Parameters<History["pushState"]>) => {
      orig(...args);
      trackPageview();
    };
  }

  // Flush periodically and on tab hide/unload
  setInterval(flush, 5000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flush();
  });
  window.addEventListener("pagehide", flush);
};

// Guard against double injection (e.g. a <Script> rendered in two layouts).
if (!window.__WEB_MONITOR_LOADED__) {
  window.__WEB_MONITOR_LOADED__ = true;
  init();
}
