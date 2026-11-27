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
  url: string;
  ts: number;
  data: Record<string, unknown>;
};

const scriptEl = document.currentScript as HTMLScriptElement | null;
const ENDPOINT = scriptEl?.dataset.endpoint || "http://localhost:4000/ingest";
const APP_ID = scriptEl?.dataset.appId || "local-app";

const queue: TelemetryEvent[] = [];
const breadcrumbs: string[] = [];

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
    url: location.pathname,
    ts: Date.now(),
    data,
  });
  if (queue.length >= 10) flush();
};

const flush = () => {
  if (!queue.length) return;
  const payload = JSON.stringify(queue.splice(0, queue.length));
  if (navigator.sendBeacon) {
    navigator.sendBeacon(
      ENDPOINT,
      new Blob([payload], { type: "application/json" }),
    );
  } else {
    fetch(ENDPOINT, { method: "POST", body: payload, keepalive: true }).catch(
      () => {},
    );
  }
};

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
if ("PerformanceObserver" in window) {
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
    message: e.message,
    filename: e.filename,
    line: e.lineno,
    breadcrumbs: [...breadcrumbs],
  }),
);

window.addEventListener("unhandledrejection", (e) =>
  enqueue("error", {
    message: String(e.reason),
    kind: "unhandledrejection",
    breadcrumbs: [...breadcrumbs],
  }),
);

const origError = console.error.bind(console);
console.error = (...args: unknown[]) => {
  pushBreadcrumb(`console.error: ${args.map(String).join(" ").slice(0, 200)}`);
  enqueue("error", {
    message: args.map(String).join(" "),
    kind: "console.error",
  });
  origError(...args);
};

// 4. Fetch tracing
const origFetch = window.fetch.bind(window);
window.fetch = async (...args) => {
  const start = performance.now();
  const target =
    typeof args[0] === "string" ? args[0] : (args[0] as Request).url;
  try {
    const res = await origFetch(...args);
    if (!target.includes(ENDPOINT)) {
      enqueue("network", {
        target,
        status: res.status,
        duration: Math.round(performance.now() - start),
      });
    }
    return res;
  } catch (err) {
    enqueue("network", {
      target,
      error: String(err),
      duration: Math.round(performance.now() - start),
    });
    throw err;
  }
};

// 5. Pageview & SPA route-change tracking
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
  history[method] = (...args) => {
    orig(...args);
    trackPageview();
  };
}

// Flush periodically and on tab hide/unload
setInterval(flush, 5000);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") flush();
});
