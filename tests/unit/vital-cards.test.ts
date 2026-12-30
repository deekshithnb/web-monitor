import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Stat } from "@/components/ui";
import { VITAL_CARD_HINT, VitalCards } from "@/components/vitals";
import { VITAL_NAMES } from "@/lib/insights";

// The web vital cards (Overview, Performance): plain names on the card, with
// what the figure means on hover instead of "p75".

describe("vital cards", () => {
  it("label each vital by name only and explain the figure on hover", () => {
    const cell = { p75: 2400, samples: 26, rating: "good" as const, split: { good: 1, warn: 0, poor: 0 } };
    const summary = Object.fromEntries(VITAL_NAMES.map((n) => [n, cell])) as Parameters<typeof VitalCards>[0]["summary"];
    const html = renderToStaticMarkup(createElement(VitalCards, { summary, selected: "LCP", hrefFor: (v) => `/performance?vital=${v}` }));
    expect(html).not.toContain("p75");
    expect(html).toContain('<div class="stat-label">LCP</div>');
    expect(html.split(`title="${VITAL_CARD_HINT}"`)).toHaveLength(VITAL_NAMES.length + 1);
  });

  it("puts a stat card's hint on hover", () => {
    expect(renderToStaticMarkup(createElement(Stat, { label: "LCP", value: "3.28 s", title: VITAL_CARD_HINT }))).toContain(`title="${VITAL_CARD_HINT}"`);
    expect(renderToStaticMarkup(createElement(Stat, { label: "Page views", value: "98" }))).not.toContain("title=");
  });
});

describe("back button", () => {
  it("is a pill link with an arrow and the list's name", async () => {
    const { BackLink } = await import("@/components/ui");
    const html = renderToStaticMarkup(createElement(BackLink, { href: "/requests?range=7d", children: "All calls" }));
    expect(html).toMatch(/^<a class="back-link" href="\/requests\?range=7d"><svg viewBox="0 0 24 24" aria-hidden="true">.*<\/svg>All calls<\/a>$/);
  });
});
