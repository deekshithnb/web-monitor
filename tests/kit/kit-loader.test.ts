// @vitest-environment jsdom
import { createElement } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { WebMonitorLoader } from "../../kit/nextjs/lib/web-monitor/WebMonitorLoader";

// The Next.js kit's loader: adds the browser script in the browser, once,
// with the settings <WebMonitorScript /> read on the server.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  document.body.innerHTML = "";
});

async function render(props: Parameters<typeof WebMonitorLoader>[0]) {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(createElement(WebMonitorLoader, props)));
  return root;
}

describe("kit loader", () => {
  it("adds one async script with the given attributes", async () => {
    await render({ attributes: { "data-app-id": "shop", "data-consent": "required", "data-env": undefined }, nonce: "n" });
    await render({ attributes: { "data-app-id": "shop" } });
    const scripts = document.querySelectorAll<HTMLScriptElement>("script#web-monitor");
    expect(scripts).toHaveLength(1);
    const [script] = scripts;
    expect(script.getAttribute("src")).toBe("/api/web-monitor/monitor.js");
    expect(script.async).toBe(true);
    expect(script.nonce).toBe("n");
    expect(script.dataset).toMatchObject({ appId: "shop", consent: "required" });
    expect(script.hasAttribute("data-env")).toBe(false);
  });

  it("renders nothing itself", async () => {
    const container = document.body.appendChild(document.createElement("div"));
    await act(async () => createRoot(container).render(createElement(WebMonitorLoader, { attributes: {} })));
    expect(container.innerHTML).toBe("");
  });
});
