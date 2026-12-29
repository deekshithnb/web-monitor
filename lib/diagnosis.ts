import { formatMs, formatVital } from "./format";
import { THRESHOLDS, type VitalName } from "./insights";
import type { SlowBreakdown, SlowFile, VitalSummary } from "./performance";

// "What's slowing this down": each vital that is not good, explained in
// plain words, with its main cause (from the breakdown of slow samples) and
// fixes for that cause. Used on the Performance page (whole site) and on a
// route's page. Pure functions, so the wording is easy to test and change.

/** Fewer slow samples than this and the cause is not worked out. */
const MIN_SLOW_SAMPLES = 3;
/** Fewer samples than this and the issue says it is an early signal. */
const FEW_SAMPLES = 20;
/** Blocking time per page view above this is reported on its own. */
const BLOCKING_PER_VIEW_MS = 300;

export type Part = { key: string; label: string; ms: number };

export type Issue = {
  vital: VitalName | "JS";
  rating: "warn" | "poor";
  /** "Main content shows late" */
  title: string;
  /** The figure: "3.28 s for most visits (good is 2.5 s or less)". */
  figure: string;
  /** What visitors experience, in one or two sentences. */
  meaning: string;
  /** Share of measured visits slower than good (0–1), when known. */
  affected?: number;
  /** The main cause, in one sentence; absent when there is too little data. */
  cause?: string;
  /** The breakdown of a slow visit, for a stacked bar. */
  parts?: Part[];
  fixes: string[];
  /** Set when the figure rests on few samples. */
  note?: string;
};

export type DiagnosisInput = {
  summary: Record<VitalName, VitalSummary>;
  breakdown: Partial<Record<VitalName, SlowBreakdown>>;
  longTasks?: { count: number; blockingMs: number };
  /** Page views in the same scope, to judge blocking time per view. */
  views?: number;
  /** Slow files in the same scope, slowest first (route pages). */
  files?: SlowFile[];
};

const TITLE: Record<VitalName, string> = {
  LCP: "Main content shows late",
  FCP: "Blank screen before anything appears",
  TTFB: "Server is slow to respond",
  INP: "Slow to react to clicks and taps",
  CLS: "Page jumps around while loading",
};

const MEANING: Record<VitalName, string> = {
  LCP: "Visitors wait for the biggest thing on the page (the hero or product image, or the main heading) before the page looks ready. This is the delay people notice most.",
  FCP: "Visitors look at an empty page before the first text or image appears, and may think the site is broken.",
  TTFB: "The server takes a long time to start sending the page after a visitor asks for it. Everything else on the page waits for this.",
  INP: "After a click or tap, the page takes a while to show any change, so buttons and menus feel stuck. Visitors click again or give up.",
  CLS: "Content moves while the page loads, so visitors lose their place or tap the wrong button, such as an ad or a different product.",
};

const PART_LABEL: Record<string, string> = {
  timeToFirstByte: "Server response",
  resourceLoadDelay: "Waiting to start loading",
  resourceLoadDuration: "Downloading the image",
  elementRenderDelay: "Waiting to be drawn",
  firstByteToFCP: "Loading CSS, fonts and scripts",
  waitingDuration: "Redirects and browser start-up",
  cacheDuration: "Checking the browser cache",
  dnsDuration: "Looking up the address (DNS)",
  connectionDuration: "Connecting (TCP and TLS)",
  requestDuration: "Server building the page",
  inputDelay: "Browser busy before handling it",
  processingDuration: "Running the click's code",
  presentationDelay: "Drawing the result",
};

const SERVER_FIXES = [
  "Cache rendered pages instead of building every request from scratch: static generation or incremental revalidation (`revalidate`) for product, category and content pages, and `Cache-Control: s-maxage` so the CDN can serve them.",
  "Don't wait for every backend call before sending HTML: stream the page with `<Suspense>` so the header and layout are sent at once and slow parts (reviews, recommendations) fill in after.",
  "Run independent backend calls in parallel (`Promise.all`) rather than one after another, and cache their responses. The Requests and Traces pages show which calls are slow.",
  "Keep the server warm and close to visitors: avoid cold starts on rarely visited pages and pick a hosting region near most of your traffic.",
];

const PART_FIXES: Record<string, string[]> = {
  resourceLoadDelay: [
    "Never lazy-load the main image: on `next/image` set `priority` (or `fetchPriority=\"high\"` and no `loading=\"lazy\"`) on the hero or first product image.",
    "Put the main image in the HTML as an `<img>`, not as a CSS background or an image added by JavaScript after the page starts, so the browser finds it straight away.",
    "Preload the image if it can only be found late (`<link rel=\"preload\" as=\"image\">`), and avoid sliders that load their first slide with JavaScript.",
  ],
  resourceLoadDuration: [
    "Serve smaller images: let `next/image` send AVIF or WebP, give it a correct `sizes` attribute so phones get phone-sized files, and compress source images.",
    "Serve images from a CDN close to visitors, with long cache headers.",
    "If the main element is a video or a very large banner, show a light poster image first.",
  ],
  elementRenderDelay: [
    "Cut render-blocking CSS and scripts in the `<head>`: load non-critical scripts with `defer`/`afterInteractive` and keep critical CSS small.",
    "Show the main content without waiting for JavaScript: render it on the server, not after hydration or behind a loading spinner.",
    "Stop fonts from hiding text: use `next/font` or `font-display: swap`.",
  ],
  firstByteToFCP: [
    "Reduce what blocks the first paint: fewer and smaller stylesheets, no synchronous scripts in the `<head>`, third-party tags loaded after the page.",
    "Use `next/font` (or `font-display: swap`) so text appears in a fallback font straight away.",
    "Avoid a full-page loading screen; send real content in the first HTML.",
  ],
  waitingDuration: [
    "Remove redirect chains (for example http → https → www → page): link and advertise the final URL directly.",
    "Check that campaign and email links point to the final page rather than through several redirects.",
  ],
  cacheDuration: ["If the site uses a service worker, make sure it answers navigations quickly or skips them."],
  dnsDuration: ["Serve the site through a CDN with fast DNS, and keep the number of different domains needed for the first view small."],
  connectionDuration: [
    "Serve the site through a CDN close to visitors with HTTP/2 or HTTP/3, so connecting is quick.",
    "Add `<link rel=\"preconnect\">` for other domains the page needs straight away (image CDN, API).",
  ],
  inputDelay: [
    "Break up long JavaScript tasks so the browser can respond between them: split heavy work, use `dynamic()` imports for code not needed on first view, and yield with `await` between steps.",
    "Load third-party scripts (chat, reviews, analytics, tag managers) after the page is interactive (`strategy=\"lazyOnload\"`).",
    "Reduce hydration work: keep large parts of the page as server components, and avoid hydrating content visitors don't interact with.",
  ],
  processingDuration: [
    "Do less in click and input handlers: show the visual change first and move other work (tracking, saving, recalculating) after it with `setTimeout` or `requestIdleCallback`.",
    "Use React `useTransition` for state updates that re-render a lot (filters, cart totals) so the click responds first.",
    "Avoid re-rendering the whole page for a small change: memoise heavy components and keep state close to where it is used.",
  ],
  presentationDelay: [
    "Keep the DOM smaller: render long lists in pages or with virtualisation, and remove hidden content that is never shown.",
    "Avoid changing the layout of the whole page after a click; animate `transform` and `opacity` rather than size and position.",
    "Use `content-visibility: auto` for long sections below the fold.",
  ],
};

const CLS_FIXES = [
  "Give every image, video and embed a size: `width` and `height` on `<img>` (automatic with `next/image`) or a CSS `aspect-ratio`.",
  "Reserve space for content that arrives later (banners, promo bars, reviews, recommendations, ads) with a `min-height`, or show it in a fixed-size placeholder.",
  "Don't insert content above what visitors are already reading; show cookie, promo and consent bars as overlays.",
  "Use `next/font` so the fallback font has the same size as the web font and text doesn't reflow when it loads.",
  "Animate with `transform` instead of changing `top`, `height` or `margin`.",
];

const JS_FIXES = [
  "Find the heaviest scripts (Performance → slow files, and the browser's own performance profiler) and load what isn't needed for the first view later with `dynamic()` imports.",
  "Load third-party tags after the page is interactive, and remove ones nobody uses any more.",
  "Split long-running work into smaller steps so the browser can respond to visitors in between.",
];

/** "most visits" figure for a vital, against its good limit. */
const figureOf = (name: VitalName, p75: number) =>
  `${formatVital(name, p75)} for most visits (good is ${formatVital(name, THRESHOLDS[name][0])} or less)`;

/** The parts of a slow sample, largest first, with labels. */
function partsOf(b: SlowBreakdown): Part[] {
  return Object.entries(b.parts)
    .filter(([, ms]) => ms > 0)
    .map(([key, ms]) => ({ key, label: PART_LABEL[key] ?? key, ms }))
    .sort((a, b) => b.ms - a.ms);
}

const share = (ms: number, parts: Part[]) => {
  const total = parts.reduce((a, p) => a + p.ms, 0);
  return total ? Math.round((ms / total) * 100) : 0;
};

/** Explains each vital that is not good, worst first, plus heavy JavaScript when it stands out. */
export function diagnose(input: DiagnosisInput): Issue[] {
  const { summary, breakdown } = input;
  const issues: Issue[] = [];
  const serverSlow = summary.TTFB.rating !== "good" && summary.TTFB.p75 !== null;

  for (const name of ["LCP", "INP", "CLS", "FCP", "TTFB"] as const) {
    const v = summary[name];
    if (v.p75 === null || (v.rating !== "warn" && v.rating !== "poor")) continue;
    const b = breakdown[name];
    const issue: Issue = {
      vital: name,
      rating: v.rating,
      title: TITLE[name],
      figure: figureOf(name, v.p75),
      meaning: MEANING[name],
      affected: v.samples ? v.split.warn + v.split.poor : undefined,
      fixes: [],
      note: v.samples < FEW_SAMPLES ? `Based on ${v.samples} measured visits, so treat this as an early signal.` : undefined,
    };
    const enough = !!b && b.slow >= MIN_SLOW_SAMPLES;

    if (name === "CLS") {
      issue.cause = enough && b.target
        ? `The element that moves most is \`${b.target}\`${b.loadState === "complete" ? ", and it moves after the page has finished loading (content added late)" : ""}.`
        : undefined;
      issue.fixes = CLS_FIXES;
    } else {
      const parts = enough ? partsOf(b) : [];
      const main = parts[0];
      if (main) {
        issue.parts = parts;
        issue.cause = causeText(name, main, parts, b!);
        if (main.key === "timeToFirstByte" || main.key === "requestDuration") {
          // LCP and FCP caused by the server point to the TTFB issue rather than repeating it.
          issue.fixes =
            name !== "TTFB" && serverSlow
              ? [`Fix the server response first (see "${TITLE.TTFB}"): it is ${share(main.ms, parts)}% of a slow visit's wait.`, ...(parts[1] ? (PART_FIXES[parts[1].key] ?? []).slice(0, 1) : [])]
              : SERVER_FIXES;
        } else {
          issue.fixes = PART_FIXES[main.key] ?? [];
        }
      } else {
        issue.fixes = name === "TTFB" ? SERVER_FIXES : name === "INP" ? PART_FIXES.inputDelay : name === "FCP" ? PART_FIXES.firstByteToFCP : PART_FIXES.resourceLoadDelay;
      }
    }
    issues.push(issue);
  }

  // Heavy JavaScript on its own, when it is clearly too much even if INP is still fine.
  const { longTasks, views } = input;
  if (longTasks && views && longTasks.blockingMs / views > BLOCKING_PER_VIEW_MS && !issues.some((i) => i.vital === "INP")) {
    issues.push({
      vital: "JS",
      rating: longTasks.blockingMs / views > BLOCKING_PER_VIEW_MS * 2 ? "poor" : "warn",
      title: "Heavy JavaScript keeps the page busy",
      figure: `${formatMs(Math.round(longTasks.blockingMs / views))} of blocking per page view (${longTasks.count} long tasks)`,
      meaning: "While JavaScript runs for long stretches the page can't respond, so taps and scrolling feel sluggish, especially on phones.",
      fixes: JS_FIXES,
    });
  }

  const slowFile = input.files?.find((f) => f.blocking > 0.5 && (f.p75 ?? 0) > 1000);
  if (slowFile) {
    const lcp = issues.find((i) => i.vital === "LCP" || i.vital === "FCP");
    lcp?.fixes.push(`\`${slowFile.name}\` blocks rendering and takes ${formatMs(slowFile.p75)} to load: load it later or make it smaller.`);
  }

  // Worst first; a slow server comes first among equals, since the other issues point to it.
  const order = { poor: 0, warn: 1 };
  const serverFirst = (i: Issue) => (i.vital === "TTFB" ? 0 : 1);
  return issues.sort((a, b) => order[a.rating] - order[b.rating] || serverFirst(a) - serverFirst(b) || (b.affected ?? 0) - (a.affected ?? 0));
}

function causeText(name: VitalName, main: Part, parts: Part[], b: SlowBreakdown) {
  const pct = share(main.ms, parts);
  const lead = `In a slow visit, most of the time (${pct}%, about ${formatMs(main.ms)}) is spent on ${main.label.toLowerCase()}.`;
  if (name === "LCP") {
    const element = b.target ? ` The main element is \`${b.target}\`${b.url ? ` (${b.url})` : ""}.` : "";
    return lead + element;
  }
  if (name === "INP") {
    const element = b.target ? ` The slowest element to respond is \`${b.target}\`.` : "";
    const when = b.loadState && b.loadState !== "complete" ? " Most slow clicks happen while the page is still loading." : "";
    return lead + element + when;
  }
  return lead;
}
