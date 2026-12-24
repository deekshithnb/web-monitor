import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The Next.js kit's settings and its script route.

vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), connection: async () => {} }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("kit settings", () => {
  const settings = async () => (await import("../../kit/nextjs/lib/web-monitor/settings")).webMonitorSettings();
  beforeEach(() => {
    for (const k of ["WEB_MONITOR_URL", "WEB_MONITOR_KEY", "WEB_MONITOR_APP_ID", "WEB_MONITOR_ENV", "WEB_MONITOR_RELEASE", "NEXT_PUBLIC_WEB_MONITOR_APP_ID", "NEXT_PUBLIC_WEB_MONITOR_ENV", "NEXT_PUBLIC_WEB_MONITOR_RELEASE", "VERCEL_GIT_COMMIT_SHA", "AWS_COMMIT_ID"]) {
      vi.stubEnv(k, "");
    }
  });

  it("reads the WEB_MONITOR_* names and trims the URL", async () => {
    vi.stubEnv("WEB_MONITOR_URL", " https://monitor.test/ ");
    vi.stubEnv("WEB_MONITOR_APP_ID", "shop");
    vi.stubEnv("WEB_MONITOR_RELEASE", "1.0");
    expect(await settings()).toMatchObject({ url: "https://monitor.test", appId: "shop", release: "1.0" });
  });

  it("still reads the NEXT_PUBLIC_ names of earlier kits", async () => {
    vi.stubEnv("NEXT_PUBLIC_WEB_MONITOR_APP_ID", "legacy");
    vi.stubEnv("NEXT_PUBLIC_WEB_MONITOR_ENV", "staging");
    expect(await settings()).toMatchObject({ appId: "legacy", env: "staging" });
  });

  it("uses the deployed commit as the release on Vercel and Amplify", async () => {
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "9f3c2a1b7d4e6f8091a2");
    expect((await settings()).release).toBe("9f3c2a1b7d4e");
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "");
    vi.stubEnv("AWS_COMMIT_ID", "083e989d1234abcd");
    expect((await settings()).release).toBe("083e989d1234");
    // A manual Amplify deploy has no commit hash.
    vi.stubEnv("AWS_COMMIT_ID", "HEAD");
    expect((await settings()).release).toBeUndefined();
  });
});

describe("kit script route", () => {
  it("serves the monitor's script from the site and keeps it when the monitor is down", async () => {
    vi.stubEnv("WEB_MONITOR_URL", "https://monitor.test");
    const fetchMock = vi.fn(async () => new Response("/* monitor script */", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    vi.resetModules();
    const { GET } = await import("../../kit/nextjs/app/api/web-monitor/monitor.js/route");

    const first = await GET();
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toContain("javascript");
    expect(await first.text()).toBe("/* monitor script */");
    expect(fetchMock).toHaveBeenCalledWith("https://monitor.test/monitor/v2.js", expect.anything());

    // Cached: no second request within 5 minutes.
    await GET();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // After 5 minutes with the monitor down, the last copy is still served.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 6 * 60_000);
    fetchMock.mockRejectedValueOnce(new Error("down"));
    const stale = await GET();
    expect(await stale.text()).toBe("/* monitor script */");
    vi.useRealTimers();
  });

  it("answers with a comment when monitoring is off", async () => {
    vi.stubEnv("WEB_MONITOR_URL", "");
    vi.resetModules();
    const { GET } = await import("../../kit/nextjs/app/api/web-monitor/monitor.js/route");
    expect(await (await GET()).text()).toContain("WEB_MONITOR_URL is not set");
  });
});

describe("kit ingest route", () => {
  const forward = async (headers: Record<string, string>) => {
    vi.stubEnv("WEB_MONITOR_URL", "https://monitor.test/");
    vi.stubEnv("WEB_MONITOR_KEY", "site-key");
    const fetchMock = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", fetchMock);
    vi.resetModules();
    const { POST } = await import("../../kit/nextjs/app/api/web-monitor/ingest/route");
    const { NextRequest } = await import("next/server");
    const res = await POST(new NextRequest("https://shop.test/api/web-monitor/ingest", { method: "POST", headers, body: '{"events":[]}' }));
    expect(res.status).toBe(204);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://monitor.test/ingest");
    return new Headers(init.headers);
  };

  it("forwards batches with the key and the visitor's country from the hosting platform", async () => {
    const sent = await forward({ "x-vercel-ip-country": "in" });
    expect(sent.get("x-web-monitor-key")).toBe("site-key");
    expect(sent.get("x-web-monitor-country")).toBe("IN");
    expect((await forward({ "cloudfront-viewer-country": "AU" })).get("x-web-monitor-country")).toBe("AU");
  });

  it("sends no country when the platform reports none or something else", async () => {
    expect((await forward({})).has("x-web-monitor-country")).toBe(false);
    expect((await forward({ "cf-ipcountry": "203.0.113.9" })).has("x-web-monitor-country")).toBe(false);
  });
});

describe("kit settings: app id and script", () => {
  beforeEach(() => {
    for (const k of ["WEB_MONITOR_URL", "WEB_MONITOR_APP_ID", "NEXT_PUBLIC_WEB_MONITOR_APP_ID", "npm_package_name"]) vi.stubEnv(k, "");
    vi.resetModules();
  });

  it("uses the project's package name as the app id when none is set", async () => {
    vi.stubEnv("npm_package_name", "@acme/shop-frontend");
    const { webMonitorSettings } = await import("../../kit/nextjs/lib/web-monitor/settings");
    expect(webMonitorSettings().appId).toBe("shop-frontend");
    vi.stubEnv("WEB_MONITOR_APP_ID", "elementvape");
    expect(webMonitorSettings().appId).toBe("elementvape");
  });

  it("falls back to package.json in the working folder", async () => {
    const { webMonitorSettings } = await import("../../kit/nextjs/lib/web-monitor/settings");
    // The tests run from this repository, whose package.json is "web-monitor".
    expect(webMonitorSettings().appId).toBe("web-monitor");
  });

  it("renders the script only when the monitor URL is set", async () => {
    const { WebMonitorScript } = await import("../../kit/nextjs/lib/web-monitor/WebMonitorScript");
    expect(WebMonitorScript({})).toBeNull();
    vi.stubEnv("WEB_MONITOR_URL", "https://monitor.test");
    const el = WebMonitorScript({ consent: "required", sampleRate: 0.5, nonce: "n" }) as {
      props: { attributes: Record<string, unknown>; nonce?: string };
    };
    expect(el.props.nonce).toBe("n");
    expect(el.props.attributes).toMatchObject({
      "data-endpoint": "/api/web-monitor/ingest",
      "data-app-id": "web-monitor",
      "data-consent": "required",
      "data-sample-rate": "0.5",
    });
  });
});

describe("kit settings: release in production", () => {
  let dir = "";
  beforeEach(() => {
    for (const k of ["WEB_MONITOR_RELEASE", "NEXT_PUBLIC_WEB_MONITOR_RELEASE", "VERCEL_GIT_COMMIT_SHA", "AWS_COMMIT_ID"]) vi.stubEnv(k, "");
    vi.stubEnv("NODE_ENV", "production");
    dir = mkdtempSync(join(tmpdir(), "wm-build-"));
    mkdirSync(join(dir, ".next"));
    writeFileSync(join(dir, ".next/BUILD_ID"), "Xy3_kq9ZtR2mPd7Lw1sAb\n");
    vi.spyOn(process, "cwd").mockReturnValue(dir);
    vi.resetModules();
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const release = async () => (await import("../../kit/nextjs/lib/web-monitor/settings")).webMonitorSettings().release;

  it("uses the Next.js build ID, also on Amplify, whose commit exists only during the build", async () => {
    expect(await release()).toBe("Xy3_kq9ZtR2mPd7Lw1sAb");
    vi.stubEnv("AWS_COMMIT_ID", "083e989d1234abcd");
    // Same release during the build (commit set) as when serving (no commit).
    expect(await release()).toBe("Xy3_kq9ZtR2mPd7Lw1sAb");
  });

  it("prefers a set release and the Vercel commit", async () => {
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "9f3c2a1b7d4e6f8091a2");
    expect(await release()).toBe("9f3c2a1b7d4e");
    vi.stubEnv("WEB_MONITOR_RELEASE", "2.4.0");
    expect(await release()).toBe("2.4.0");
  });

  it("has no release before a build", async () => {
    rmSync(join(dir, ".next"), { recursive: true });
    vi.stubEnv("AWS_COMMIT_ID", "");
    expect(await release()).toBeUndefined();
  });
});
