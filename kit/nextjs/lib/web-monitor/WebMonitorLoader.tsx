"use client";

import { useEffect } from "react";

// Web Monitor kit for Next.js: adds the browser script after hydration.
// <WebMonitorScript /> renders this instead of a <script> tag: any script tag
// in the server-rendered root layout made Next.js load another page's chunks
// on every page (155 KB gzip on one site). Injected here, the page's HTML is
// unchanged and the script still loads once, after the page is interactive.

type Props = {
  /** data-* attributes for monitor.js; undefined ones are left out. */
  attributes: Record<string, string | undefined>;
  nonce?: string;
};

export function WebMonitorLoader({ attributes, nonce }: Props) {
  useEffect(() => {
    if (document.getElementById("web-monitor")) return;
    const script = document.createElement("script");
    script.id = "web-monitor";
    script.src = "/api/web-monitor/monitor.js";
    script.async = true;
    if (nonce) script.nonce = nonce;
    for (const [name, value] of Object.entries(attributes)) {
      if (value !== undefined) script.setAttribute(name, value);
    }
    document.body.appendChild(script);
  }, [attributes, nonce]);

  return null;
}
