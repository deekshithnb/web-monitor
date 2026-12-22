import {
  onCLS,
  onFCP,
  onINP,
  onLCP,
  onTTFB,
  type MetricWithAttribution,
} from "web-vitals/attribution";

// Browser script v2, served at /monitor/v2.js (and /monitor.js for sites
// added before v2). Every setting is a data-* attribute on the script tag,
// so the same tag works on a plain HTML site and through next/script.

export const VERSION = "2.3.0";

type EventType = "vital" | "longtask" | "error" | "network" | "pageview" | "click" | "resource" | "presence";

type TelemetryEvent = {
  type: EventType;
  appId: string;
  env?: string;
  release?: string;
  host: string;
  url: string;
  ts: number;
  sessionId?: string;
  data: Record<string, unknown>;
};

declare global {
  interface Window {
    __WEB_MONITOR_LOADED__?: boolean;
  }
}

// ---------------------------------------------------------------------------
// Settings

// document.currentScript is null when the script runs from a bundle or a
// callback, so fall back to the first tag that carries our attributes.
const scriptEl = (document.currentScript ||
  document.querySelector("script[data-app-id], script[data-endpoint]")) as HTMLScriptElement | null;
const attr = (name: string) => scriptEl?.dataset[name]?.trim() || undefined;

const rate = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return v !== undefined && Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : fallback;
};
const flag = (v: string | undefined, fallback: boolean) =>
  v === undefined ? fallback : !/^(false|0|off|no)$/i.test(v);

// Comma-separated; "/…/" entries are regular expressions, anything else is
// matched as case-insensitive text.
const matchers = (v: string | undefined) => toMatchers((v ?? "").split(","));
const toMatchers = (list: string[]) =>
  list
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const re = /^\/(.+)\/([a-z]*)$/.exec(s);
      if (re) {
        try {
          return new RegExp(re[1], re[2]);
        } catch {}
      }
      return s.toLowerCase();
    });
const matchesAny = (text: string, list: (string | RegExp)[]) =>
  list.some((m) => (typeof m === "string" ? text.toLowerCase().includes(m) : m.test(text)));

// The ingest route sits next to the script unless the site proxies it, so
// a tag with only data-app-id works when loaded straight from the monitor.
const scriptOrigin = scriptEl?.src ? new URL(scriptEl.src, location.href).origin : location.origin;
const ENDPOINT = new URL(attr("endpoint") || `${scriptOrigin}/ingest`, location.href).href;

const config = {
  appId: attr("appId") || "unknown",
  env: attr("env"),
  release: attr("release"),
  // Only for direct (cross-origin) sending; a proxy on the site adds the key instead.
  key: attr("key"),
  // Share of sessions that send performance data and journeys (vitals,
  // page views, clicks, long tasks, requests), and share of page loads that
  // send errors.
  sampleRate: rate(attr("sampleRate"), 1),
  errorSampleRate: rate(attr("errorSampleRate"), 1),
  ignoreErrors: matchers(attr("ignoreErrors")),
  ignoreUrls: matchers(attr("ignoreUrls")),
  // "required": send nothing until WebMonitor.setConsent(true).
  consentRequired: attr("consent") === "required",
  captureConsole: flag(attr("captureConsole"), true),
  captureNetwork: flag(attr("captureNetwork"), true),
  ignoreBots: flag(attr("ignoreBots"), true),
  // "false": no session id and no clicks.
  sessions: flag(attr("sessions"), true),
  // "false": clicks record the element only, not its label.
  clickText: flag(attr("clickText"), true),
  // "false": no traceparent header on the site's own requests.
  traceRequests: flag(attr("traceRequests"), true),
  // Other origins that accept a traceparent header (their CORS settings must
  // allow it), e.g. "https://api.example.com".
  traceOrigins: (attr("traceOrigins") ?? "")
    .split(",")
    .map((o) => {
      try {
        return new URL(o.trim()).origin;
      } catch {
        return "";
      }
    })
    .filter(Boolean),
};

const sampledErrors = Math.random() < config.errorSampleRate;

// ---------------------------------------------------------------------------
// Noise filtering

// Headless browsers, crawlers and page-speed tools would skew the vitals.
const IS_BOT =
  navigator.webdriver ||
  /bot|crawl|spider|slurp|HeadlessChrome|Lighthouse|PTST|Chrome-Lighthouse|facebookexternalhit/i.test(navigator.userAgent);

// Errors visitors' browsers cause that the site cannot fix.
const BUILT_IN_IGNORED_ERRORS = toMatchers([
  // Cross-origin script errors carry no message, file or stack.
  "/^Script error\\.?$/",
  "ResizeObserver loop",
  // Extensions and in-app browsers.
  "__gCrWeb",
  "instantSearchSDKJSBridgeClearHighlight",
  "Non-Error promise rejection captured",
]);
// Framework dev tooling (the Next.js error overlay) talks to the dev server.
const DEV_TOOLING_URL = /\/__nextjs_|\/_next\/webpack-hmr/;
const EXTENSION_URL = /(chrome|moz|safari(-web)?|ms-browser)-extension:\/\//;

const MAX_ERRORS_PER_PAGE = 50;
const MAX_REPEATS = 5;
const errorCounts = new Map<string, number>();
let errorTotal = 0;

function shouldSendError(message: string, location: string) {
  // Rules see the message both as reported ("Uncaught TypeError: x is
  // undefined" in Chrome) and without the "Uncaught" and error-name prefixes.
  const bare = message.replace(/^Uncaught /, "").replace(/^\w*(Error|Exception): /, "");
  const ignored = (list: (string | RegExp)[]) => matchesAny(message, list) || matchesAny(bare, list);
  if (ignored(BUILT_IN_IGNORED_ERRORS) || ignored(config.ignoreErrors)) return false;
  if (EXTENSION_URL.test(location)) return false;
  if (location && config.ignoreUrls.length && matchesAny(location, config.ignoreUrls)) return false;
  // A loop that throws on every frame would otherwise flood the monitor.
  if (errorTotal >= MAX_ERRORS_PER_PAGE) return false;
  const seen = errorCounts.get(message) ?? 0;
  if (seen >= MAX_REPEATS) return false;
  errorCounts.set(message, seen + 1);
  errorTotal++;
  return true;
}

// ---------------------------------------------------------------------------
// Server trace link

// A server that traces requests can render
// <meta name="traceparent" content="00-<trace id>-<span id>-01"> so errors on
// that page open the trace of the request that rendered it. After a
// client-side route change the page no longer belongs to that request.
// The tag is read when an error happens, because a streamed page (React
// Suspense) can add it after this script has loaded.
const TRACEPARENT = /^00-([0-9a-f]{32})-[0-9a-f]{16}-[0-9a-f]{2}$/;
const firstPath = location.pathname;
let pageTraceId: string | undefined;
const currentTraceId = () => {
  if (location.pathname !== firstPath) return undefined;
  pageTraceId ??= TRACEPARENT.exec(
    document.querySelector<HTMLMetaElement>('meta[name="traceparent"]')?.content.trim() ?? "",
  )?.[1];
  return pageTraceId;
};

// Requests the page makes later get their own trace: a traceparent header
// on the site's own fetch and XHR calls, so a server with the kit continues
// it and a failed request opens the server trace behind it. Only same-origin
// requests and data-trace-origins get the header; on other sites an unknown
// header makes the browser ask for CORS permission and can break the call.
const randomHex = (bytes: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, "0")).join("");

function newTraceparent(target: string) {
  if (!config.traceRequests || typeof crypto?.getRandomValues !== "function") return undefined;
  let origin: string;
  try {
    origin = new URL(target, location.href).origin;
  } catch {
    return undefined;
  }
  if (origin !== location.origin && !config.traceOrigins.includes(origin)) return undefined;
  const traceId = randomHex(16);
  return { traceId, header: `00-${traceId}-${randomHex(8)}-01` };
}

// ---------------------------------------------------------------------------
// Helpers

const origFetch = window.fetch.bind(window);
const breadcrumbs: string[] = [];

const isOwnRequest = (target: string) => {
  try {
    return new URL(target, location.href).href.startsWith(ENDPOINT);
  } catch {
    return false;
  }
};

const toTarget = (input: RequestInfo | URL): string => {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
};

/** fetch arguments with a traceparent header added, unless the call already has one. */
function withTraceHeader(args: Parameters<typeof fetch>, target: string) {
  const trace = newTraceparent(target);
  if (!trace) return undefined;
  const [input, init] = args;
  try {
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    if (headers.has("traceparent")) return undefined;
    headers.set("traceparent", trace.header);
    return { args: [input, { ...init, headers }] as Parameters<typeof fetch>, traceId: trace.traceId };
  } catch {
    return undefined;
  }
}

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
  v instanceof Error ? { name: v.name, stack: v.stack?.split("\n").slice(0, 15).join("\n") } : {};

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

// ---------------------------------------------------------------------------
// Sessions

// A session is one visitor's activity until 30 minutes without any; the id
// is random and says nothing about who the visitor is. It is kept in
// localStorage, so it continues across pages and tabs of the site, but only
// once consent is given; before that it lives in memory for this page.
// Performance sampling is decided per session, so a journey is either
// recorded whole or not at all.
const SESSION_KEY = "web-monitor-session";
const SESSION_IDLE_MS = 30 * 60_000;
type Session = { id: string; sampled: boolean; lastActive: number };

const randomId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
const newSession = (): Session => ({ id: randomId(), sampled: Math.random() < config.sampleRate, lastActive: Date.now() });

function storedSession(): Session | null {
  try {
    const s = JSON.parse(localStorage.getItem(SESSION_KEY) ?? "null") as Session | null;
    if (s && /^[0-9a-f]{32}$/.test(s.id) && Date.now() - s.lastActive < SESSION_IDLE_MS) return s;
  } catch {}
  return null;
}

let lastSaved = 0;
function saveSession(force = false) {
  // Writes at most every 5 seconds; activity in between only moves lastActive.
  if (!config.sessions || consent !== "granted" || (!force && Date.now() - lastSaved < 5000)) return;
  lastSaved = Date.now();
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {}
}

function touchSession() {
  const now = Date.now();
  if (now - session.lastActive > SESSION_IDLE_MS) {
    session = newSession();
    lastSaved = 0;
  }
  session.lastActive = now;
  saveSession();
}

// ---------------------------------------------------------------------------
// Queue and sending

const PRESENCE_INTERVAL_MS = 60_000;
// Switching tabs back and forth sends at most one extra ping per 15 seconds.
const PRESENCE_MIN_GAP_MS = 15_000;

const queue: TelemetryEvent[] = [];
// Held while consent is pending, so the page view and early vitals are not lost.
const MAX_PENDING = 200;
let consent: "granted" | "pending" | "denied" = config.consentRequired ? "pending" : "granted";
let session: Session = (consent === "granted" && config.sessions ? storedSession() : null) ?? newSession();
// Stays false for bots and a second copy of the script.
let active = false;

const enqueue = (type: EventType, data: Record<string, unknown>) => {
  if (!active || consent === "denied") return;
  // A presence ping says "still on the page", not activity: it neither keeps
  // the session alive nor follows performance sampling, so every visitor counts.
  if (type !== "presence") touchSession();
  if (type === "error" ? !sampledErrors : type !== "presence" && !session.sampled) return;
  if (consent === "pending" && queue.length >= MAX_PENDING) return;
  const event: TelemetryEvent = {
    type,
    appId: config.appId,
    env: config.env,
    release: config.release,
    host: location.host,
    url: location.pathname,
    ts: Date.now(),
    sessionId: config.sessions ? session.id : undefined,
    data,
  };
  queue.push(event);
  if (queue.length >= 10) flush();
  return event;
};

export function flush() {
  if (!queue.length || consent !== "granted") return;
  const payload = JSON.stringify({
    key: config.key,
    sdk: `web-monitor-js/${VERSION}`,
    events: queue.splice(0, queue.length),
  });
  // text/plain is a CORS-safelisted type, so cross-origin beacons are sent
  // without a preflight (application/json beacons are rejected by browsers).
  const sent = !!navigator.sendBeacon && navigator.sendBeacon(ENDPOINT, new Blob([payload], { type: "text/plain" }));
  if (!sent) {
    origFetch(ENDPOINT, {
      method: "POST",
      body: payload,
      headers: { "Content-Type": "text/plain" },
      keepalive: true,
    }).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Public API: window.WebMonitor

/** With data-consent="required": true starts sending, false drops what was collected and stops. */
export function setConsent(granted: boolean) {
  if (granted) {
    consent = "granted";
    // Continue a session from an earlier page, or keep this page's one.
    session = (config.sessions ? storedSession() : null) ?? session;
    for (const e of queue) if (e.sessionId) e.sessionId = session.id;
    saveSession(true);
    flush();
  } else {
    consent = "denied";
    queue.length = 0;
  }
}

/** Reports an error the site caught itself. */
export function captureError(error: unknown, extra?: Record<string, unknown>) {
  recordError(error, { kind: "captured", ...(extra ? { attrs: extra } : {}) });
}

function recordError(error: unknown, data: Record<string, unknown>, fallbackMessage = stringify(error)) {
  const details = errorDetails(error);
  const message = typeof data.message === "string" ? data.message : fallbackMessage;
  const location = [data.filename, details.stack].filter(Boolean).join("\n");
  if (!shouldSendError(message, location)) return;
  enqueue("error", {
    ...details,
    ...data,
    message: message.slice(0, 2000),
    traceId: currentTraceId(),
    ...BROWSER_INFO,
    breadcrumbs: [...breadcrumbs],
  });
}

// ---------------------------------------------------------------------------
// Clicks

// The element a click means: the nearest link, button or control around
// the clicked node.
const INTERACTIVE =
  "a,button,summary,select,label,[role=button],[role=link],[role=tab],[role=menuitem],[role=option],[role=checkbox],[role=switch],input,[onclick]";
const LABELLED = new Set(["a", "button", "summary", "label", "option"]);
const MAX_CLICKS_PER_PAGE = 200;
const RAGE_CLICKS = 3;
const REPEAT_MS = 1000;

const cleanText = (text: string | null | undefined) => text?.replace(/\s+/g, " ").trim().slice(0, 40) || undefined;

/** A short CSS-like description: tag, id, two stable classes, test id or name. */
function describeElement(el: Element) {
  const tag = el.tagName.toLowerCase();
  // Generated ids and class names (CSS modules, styled-components) change
  // with every build, so they are left out.
  const id = /^[A-Za-z][\w-]{0,40}$/.test(el.id) && !/\d{3,}|^:r/.test(el.id) ? `#${el.id}` : "";
  const classes = [...el.classList]
    .filter((c) => c.length <= 30 && !/\d{3,}|__|^css-|^sc-|^jsx-/.test(c))
    .slice(0, 2)
    .map((c) => `.${c}`)
    .join("");
  const testId = el.getAttribute("data-testid");
  const name = el.getAttribute("name");
  const attr = testId ? `[data-testid="${testId.slice(0, 40)}"]` : name ? `[name="${name.slice(0, 40)}"]` : "";
  return `${tag}${id}${classes}${attr}`.slice(0, 120);
}

// The label a visitor sees: aria-label, or the visible text of links and
// buttons. Never the value of a field, except a submit button's caption.
// Anything inside [data-monitor-private] is recorded without text.
function elementLabel(el: Element) {
  if (!config.clickText || el.closest("[data-monitor-private]")) return undefined;
  const aria = cleanText(el.getAttribute("aria-label") ?? el.getAttribute("title"));
  if (aria) return aria;
  const tag = el.tagName.toLowerCase();
  if (tag === "input") {
    const type = (el as HTMLInputElement).type;
    return type === "submit" || type === "button" ? cleanText((el as HTMLInputElement).value) : undefined;
  }
  return LABELLED.has(tag) || el.getAttribute("role") ? cleanText(el.textContent) : undefined;
}

let clicks = 0;
let lastClick: { selector: string; at: number; event?: TelemetryEvent } | null = null;

function recordClick(e: MouseEvent) {
  const target = e.target instanceof Element ? e.target : null;
  if (!target) return;
  const el = target.closest(INTERACTIVE) ?? target;
  const selector = describeElement(el);
  const now = performance.now();
  // Repeated clicks on the same element are one event with a count; three
  // or more within a second each are "rage clicks", a sign something did
  // not respond.
  if (lastClick?.selector === selector && now - lastClick.at < REPEAT_MS && lastClick.event && queue.includes(lastClick.event)) {
    const data = lastClick.event.data;
    data.count = Number(data.count ?? 1) + 1;
    if (Number(data.count) >= RAGE_CLICKS) data.rage = true;
    lastClick.at = now;
    return;
  }
  if (clicks >= MAX_CLICKS_PER_PAGE) return;
  clicks++;
  const text = elementLabel(el);
  let href: string | undefined;
  if (el instanceof HTMLAnchorElement && el.href) {
    try {
      const url = new URL(el.href);
      href = url.origin === location.origin ? url.pathname : url.host;
    } catch {}
  }
  pushBreadcrumb(`click: ${selector}${text ? ` "${text}"` : ""}`);
  lastClick = { selector, at: now, event: enqueue("click", { selector, text, href }) };
}

// ---------------------------------------------------------------------------
// Slow files

const SLOW_RESOURCE_MS = 1000;
const LARGE_RESOURCE_BYTES = 500 * 1024;
const MAX_RESOURCES_PER_PAGE = 5;
let resourcesThisPage = 0;

// By initiator when the content type and file name say nothing. "link"
// stays "other": React and frameworks preload images and fonts with <link>.
const RESOURCE_KINDS: Record<string, string> = {
  img: "image",
  image: "image",
  css: "css",
  script: "script",
  video: "media",
  audio: "media",
  link: "other",
};

function resourceKind(entry: PerformanceResourceTiming) {
  const type = (entry as PerformanceResourceTiming & { contentType?: string }).contentType ?? "";
  if (type.startsWith("image/")) return "image";
  if (type.startsWith("font/") || type.includes("font")) return "font";
  if (type === "text/css") return "css";
  if (type.includes("javascript")) return "script";
  if (type.startsWith("video/") || type.startsWith("audio/")) return "media";
  const path = entry.name.split(/[?#]/)[0].toLowerCase();
  if (/\.(woff2?|ttf|otf|eot)$/.test(path)) return "font";
  if (/\.(png|jpe?g|gif|webp|avif|svg|ico)$/.test(path)) return "image";
  if (/\.css$/.test(path)) return "css";
  if (/\.m?js$/.test(path)) return "script";
  return RESOURCE_KINDS[entry.initiatorType];
}

function recordResource(entry: PerformanceResourceTiming) {
  if (resourcesThisPage >= MAX_RESOURCES_PER_PAGE || isOwnRequest(entry.name) || entry.name === scriptEl?.src) return;
  const kind = resourceKind(entry);
  if (!kind) return;
  // Sizes are 0 for other sites' files unless they send Timing-Allow-Origin.
  const bytes = entry.encodedBodySize || entry.transferSize || 0;
  if (entry.duration < SLOW_RESOURCE_MS && bytes < LARGE_RESOURCE_BYTES) return;
  let target: string;
  try {
    const url = new URL(entry.name);
    target = url.origin === location.origin ? url.pathname : `${url.host}${url.pathname}`;
  } catch {
    return;
  }
  if (config.ignoreUrls.length && matchesAny(target, config.ignoreUrls)) return;
  resourcesThisPage++;
  const blocking = (entry as PerformanceResourceTiming & { renderBlockingStatus?: string }).renderBlockingStatus;
  enqueue("resource", {
    target: target.slice(0, 300),
    kind,
    duration: Math.round(entry.duration),
    bytes: bytes || undefined,
    // Served from the browser cache: transferred nothing but has a body.
    cached: entry.transferSize === 0 && entry.decodedBodySize > 0 ? true : undefined,
    blocking: blocking === "blocking" ? true : undefined,
  });
}

// ---------------------------------------------------------------------------
// Collection

const init = () => {
  // 1. Web vitals with attribution (for the Performance page hints)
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

  // 2. Main-thread long tasks (>50 ms)
  if ("PerformanceObserver" in window && PerformanceObserver.supportedEntryTypes?.includes("longtask")) {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        enqueue("longtask", { duration: entry.duration, startTime: entry.startTime });
      }
    }).observe({ type: "longtask", buffered: true });
  }

  // 3b. Slow files: images, stylesheets, scripts and fonts that took at
  // least SLOW_RESOURCE_MS or are bigger than LARGE_RESOURCE_BYTES, at most
  // MAX_RESOURCES_PER_PAGE per page view. fetch and XHR calls are recorded
  // as requests (step 4) instead.
  if ("PerformanceObserver" in window && PerformanceObserver.supportedEntryTypes?.includes("resource")) {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as PerformanceResourceTiming[]) recordResource(entry);
    }).observe({ type: "resource", buffered: true });
  }

  // 3. Uncaught errors, rejections and console.error
  window.addEventListener("error", (e) => {
    // Failed <img>/<script> loads also fire "error", without a message.
    if (!e.message && !e.error) return;
    recordError(e.error, { message: e.message, filename: e.filename, line: e.lineno });
  });

  window.addEventListener("unhandledrejection", (e) =>
    recordError(e.reason, { kind: "unhandledrejection" }),
  );

  if (config.captureConsole) {
    const origError = console.error.bind(console);
    console.error = (...args: unknown[]) => {
      const message = args.map(stringify).join(" ");
      pushBreadcrumb(`console.error: ${message.slice(0, 200)}`);
      recordError(args.find((a) => a instanceof Error), { kind: "console.error", message });
      origError(...args);
    };
  }

  // 4. fetch and XHR timing. Requests the page cancelled are not failures.
  const ignoredRequest = (fullTarget: string) => {
    const target = withoutQuery(fullTarget);
    return DEV_TOOLING_URL.test(target) || (config.ignoreUrls.length > 0 && matchesAny(target, config.ignoreUrls));
  };
  const recordRequest = (
    fullTarget: string,
    start: number,
    result: { status?: number; error?: string },
    traceId?: string,
  ) => {
    if (ignoredRequest(fullTarget)) return;
    enqueue("network", { target: withoutQuery(fullTarget), ...result, duration: Math.round(performance.now() - start), traceId });
  };

  if (config.captureNetwork) {
    window.fetch = async (...args: Parameters<typeof fetch>) => {
      const start = performance.now();
      let fullTarget = "";
      try {
        fullTarget = toTarget(args[0]);
      } catch {}
      const track = !isOwnRequest(fullTarget);
      const traced = track && !ignoredRequest(fullTarget) ? withTraceHeader(args, fullTarget) : undefined;
      try {
        const res = await origFetch(...(traced?.args ?? args));
        if (track) recordRequest(fullTarget, start, { status: res.status }, traced?.traceId);
        return res;
      } catch (err) {
        const aborted = err instanceof DOMException && err.name === "AbortError";
        if (track && !aborted) recordRequest(fullTarget, start, { error: String(err) }, traced?.traceId);
        throw err;
      }
    };

    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    const origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
    const xhrTargets = new WeakMap<XMLHttpRequest, string>();
    const xhrHasTrace = new WeakSet<XMLHttpRequest>();
    XMLHttpRequest.prototype.setRequestHeader = function (this: XMLHttpRequest, name: string, value: string) {
      if (name.toLowerCase() === "traceparent") xhrHasTrace.add(this);
      return origSetHeader.call(this, name, value);
    };
    XMLHttpRequest.prototype.open = function (
      this: XMLHttpRequest,
      method: string,
      url: string | URL,
      ...rest: unknown[]
    ) {
      xhrTargets.set(this, String(url));
      xhrHasTrace.delete(this);
      return (origOpen as (...a: unknown[]) => void).call(this, method, url, ...rest);
    } as typeof XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.send = function (this: XMLHttpRequest, body) {
      const fullTarget = xhrTargets.get(this) || "";
      if (!isOwnRequest(fullTarget)) {
        const start = performance.now();
        const trace = xhrHasTrace.has(this) || ignoredRequest(fullTarget) ? undefined : newTraceparent(fullTarget);
        if (trace) {
          try {
            origSetHeader.call(this, "traceparent", trace.header);
          } catch {}
        }
        let aborted = false;
        this.addEventListener("abort", () => (aborted = true));
        this.addEventListener("loadend", () => {
          if (aborted) return;
          recordRequest(fullTarget, start, this.status ? { status: this.status } : { error: "XHR failed" }, trace?.traceId);
        });
      }
      return origSend.call(this, body);
    };
  }

  // 5. Clicks: which element, never what was typed
  if (config.sessions) document.addEventListener("click", recordClick, { capture: true, passive: true });

  // 6. Page views, including client-side route changes
  let lastUrl = "";
  const trackPageview = () => {
    const current = location.pathname + location.search;
    if (current === lastUrl) return;
    // A client-side route change starts a new page; the first page view
    // keeps what the buffered observer already counted.
    if (lastUrl) resourcesThisPage = 0;
    lastUrl = current;
    pushBreadcrumb(`navigate: ${location.pathname}`);
    enqueue("pageview", { referrer: document.referrer || null, ...BROWSER_INFO });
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

  // 7. Live visitors: a small ping when the page opens and every 60 seconds
  // while the tab is visible, so the dashboard can count who is on the site
  // right now. Only after consent, like everything else.
  let lastPing = 0;
  const ping = () => {
    if (document.visibilityState !== "visible" || Date.now() - lastPing < PRESENCE_MIN_GAP_MS) return;
    lastPing = Date.now();
    enqueue("presence", { id: session.id });
    flush();
  };
  ping();
  setInterval(ping, PRESENCE_INTERVAL_MS);
  document.addEventListener("visibilitychange", ping);

  // Send every 5 seconds and when the tab is hidden or closed.
  setInterval(flush, 5000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flush();
  });
  window.addEventListener("pagehide", flush);
};

// Guard against double injection (e.g. a <Script> rendered in two layouts).
if (!window.__WEB_MONITOR_LOADED__ && !(config.ignoreBots && IS_BOT)) {
  window.__WEB_MONITOR_LOADED__ = true;
  active = true;
  init();
}
