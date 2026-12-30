import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/" }));
vi.mock("@/app/login/actions", () => ({ logout: async () => {} }));

const { Logo } = await import("@/components/Logo");
const { Sidebar } = await import("@/components/Sidebar");
const { monitorName } = await import("@/lib/config");
const { config } = await import("@/proxy");

describe("product name", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("defaults to Sightglass", () => {
    vi.stubEnv("MONITOR_NAME", "");
    expect(monitorName()).toBe("Sightglass");
  });

  it("still lets MONITOR_NAME tell copies apart", () => {
    vi.stubEnv("MONITOR_NAME", "  Shop Monitor ");
    expect(monitorName()).toBe("Shop Monitor");
  });
});

describe("Sightglass mark", () => {
  it("draws from theme colours so it reads in light and dark mode", () => {
    const html = renderToStaticMarkup(createElement(Logo, { size: 32 }));
    expect(html).toContain('width="32"');
    expect(html).toContain('viewBox="0 0 32 32"');
    expect(html).toContain('fill="var(--accent)"');
    expect(html).toContain('stroke="var(--surface)"');
    expect(html).toContain('aria-hidden="true"');
  });

  it("is the menu toggle: logo and name when expanded", () => {
    const html = renderToStaticMarkup(createElement(Sidebar, { name: "Sightglass", initialCollapsed: false, account: null }));
    const toggle = html.match(/<button[^>]*class="side-item side-toggle"[^>]*>.*?<\/button>/)?.[0] ?? "";
    expect(toggle).toContain('aria-label="Sightglass, collapse menu"');
    expect(toggle).toContain('aria-expanded="true"');
    expect(toggle).toMatch(/<svg class="logo"[^>]*>.*<\/svg><span class="side-brand-name">Sightglass<\/span>/);
    // No separate panel icon any more.
    expect(toggle).not.toContain("side-icon");
  });

  it("shows only the logo on the collapsed rail, with the name kept for screen readers", () => {
    const html = renderToStaticMarkup(createElement(Sidebar, { name: "Sightglass", initialCollapsed: true, account: null }));
    expect(html).toContain('aria-label="Sightglass, expand menu"');
    expect(html).toContain('aria-expanded="false"');
    const css = readFileSync(new URL("../../app/globals.css", import.meta.url), "utf8");
    expect(css).toContain(".sidebar.collapsed:not(.mobile-open) :is(.side-brand-name, .side-label) {");
    expect(css).toContain(".sidebar:not(.mobile-open) :is(.side-brand-name, .side-label) {");
  });
});

describe("browser tab icon", () => {
  const svg = readFileSync(new URL("../../app/icon.svg", import.meta.url), "utf8");

  it("is the same drawing as the sidebar mark", () => {
    const pulse = renderToStaticMarkup(createElement(Logo)).match(/<path d="([^"]+)"/)?.[1];
    expect(pulse).toBeTruthy();
    expect(svg).toContain(`d="${pulse}"`);
    expect(svg).toContain('viewBox="0 0 32 32"');
  });

  it("switches colours with the browser's dark mode", () => {
    expect(svg).toMatch(/@media \(prefers-color-scheme: dark\)\s*{[^}]*#7ea2ff/);
  });

  it("loads without signing in", () => {
    const matcher = new RegExp(`^${config.matcher[0]}$`);
    expect(matcher.test("/icon.svg")).toBe(false);
    expect(matcher.test("/favicon.ico")).toBe(false);
    expect(matcher.test("/issues")).toBe(true);
  });
});
