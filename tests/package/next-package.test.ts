import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The npm package for Next.js sites (packages/next): its catch-all route, the
// `web-monitor init` command on throwaway projects, and the built package.

vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), connection: async () => {} }));

const ROOT = join(import.meta.dirname, "../..");
const PKG = join(ROOT, "packages/next");
const BIN = join(PKG, "bin/web-monitor.mjs");
const NAME = "@deekshithnb/web-monitor";

const run = (cmd: string, args: string[], cwd: string, env: Record<string, string> = {}) =>
  new Promise<{ code: number; out: string }>((resolve) => {
    // A clean environment, so the machine's own settings do not leak in.
    const childEnv: NodeJS.ProcessEnv = { NODE_ENV: "test", PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env };
    execFile(cmd, args, { cwd, env: childEnv, timeout: 120_000 }, (err, stdout, stderr) =>
      resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: stdout + stderr }),
    );
  });
const init = (dir: string, args: string[] = []) => run(process.execPath, [BIN, "init", "--no-install", ...args], dir);

// dist/ is not in git: build it once, so every test sees the package as
// published (the mark-deploy command loads dist/scripts).
beforeAll(async () => {
  const res = await run(process.execPath, [join(ROOT, "node_modules/tsup/dist/cli-default.js")], PKG);
  if (res.code !== 0) throw new Error(`package build failed:\n${res.out}`);
}, 120_000);

describe("catch-all route", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  const req = (path: string, init?: RequestInit) => new Request(`https://shop.test/api/web-monitor/${path}`, init) as never;

  it("serves the script, forwards data with the key, and answers 404 to anything else", async () => {
    vi.stubEnv("WEB_MONITOR_URL", "https://monitor.test/");
    vi.stubEnv("WEB_MONITOR_KEY", "secret");
    const fetchMock = vi.fn(async (url: string) => new Response(url.endsWith(".js") ? "/* script */" : "{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    vi.resetModules();
    const { GET, POST } = await import("../../packages/next/src/route");

    expect(await (await GET(req("monitor.js"))).text()).toBe("/* script */");
    expect(fetchMock).toHaveBeenLastCalledWith("https://monitor.test/monitor/v2.js", expect.anything());

    const sent = await POST(req("ingest", { method: "POST", body: '{"events":[]}' }));
    expect(sent.status).toBe(204);
    const [url, options] = fetchMock.mock.calls.at(-1) as unknown as [string, RequestInit];
    expect(url).toBe("https://monitor.test/ingest");
    expect(options.headers).toMatchObject({ "X-Web-Monitor-Key": "secret" });
    expect(options.body).toBe('{"events":[]}');

    expect((await GET(req("ingest"))).status).toBe(404);
    expect((await POST(req("monitor.js", { method: "POST", body: "x" }))).status).toBe(404);
    expect((await GET(req("other/monitor.js.map"))).status).toBe(404);
  });
});

describe("web-monitor init", () => {
  let dir = "";
  const layout = (body = '      <body className="x">{children}</body>') =>
    `import type { Metadata } from "next";\nimport "./globals.css";\n\nexport default function RootLayout({ children }: { children: React.ReactNode }) {\n  return (\n    <html lang="en">\n${body}\n    </html>\n  );\n}\n`;
  const project = (opts: { src?: boolean; files?: Record<string, string> } = {}) => {
    const app = opts.src ? join(dir, "src", "app") : join(dir, "app");
    mkdirSync(app, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@acme/shop-frontend", dependencies: { next: "16.0.0" } }));
    writeFileSync(join(dir, "tsconfig.json"), "{}");
    writeFileSync(join(app, "layout.tsx"), layout());
    for (const [name, content] of Object.entries(opts.files ?? {})) {
      mkdirSync(join(dir, name, ".."), { recursive: true });
      writeFileSync(join(dir, name), content);
    }
  };
  const read = (name: string) => readFileSync(join(dir, name), "utf8");

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "wm-init-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("adds one-line instrumentation and route files, the layout script and the settings", async () => {
    project();
    const res = await init(dir, ["--url", "https://monitor.test/", "--key", "secret"]);
    expect(res.code).toBe(0);

    expect(read("instrumentation.ts")).toContain(`export { register, onRequestError } from "${NAME}/instrumentation";`);
    expect(read("app/api/web-monitor/[...path]/route.ts")).toContain(`export { GET, POST } from "${NAME}/route";`);

    const updated = read("app/layout.tsx");
    expect(updated).toContain(`import "./globals.css";\nimport { WebMonitor } from "${NAME}";`);
    expect(updated).toContain('      <body className="x">\n        {children}\n        <WebMonitor />\n      </body>');

    // Only the URL and key: the app ID comes from package.json.
    const env = read(".env.local");
    expect(env).toContain("WEB_MONITOR_URL=https://monitor.test\n");
    expect(env).toContain("WEB_MONITOR_KEY=secret\n");
    expect(env).not.toContain("WEB_MONITOR_APP_ID");
    expect(read(".gitignore")).toContain(".env*.local");
    expect(res.out).toContain("app id   shop-frontend");
    expect(res.out).toContain("set WEB_MONITOR_URL and WEB_MONITOR_KEY");
  });

  it("is safe to run twice and never changes an existing instrumentation file", async () => {
    project({ files: { "instrumentation.ts": "export function register() {}\n" } });
    await init(dir, ["--url", "https://monitor.test", "--key", "k"]);
    const layoutOnce = read("app/layout.tsx");
    const envOnce = read(".env.local");

    const res = await init(dir, ["--url", "https://other.test", "--key", "other"]);
    expect(res.code).toBe(0);
    expect(read("app/layout.tsx")).toBe(layoutOnce);
    expect(read(".env.local")).toBe(envOnce);
    expect(read("instrumentation.ts")).toBe("export function register() {}\n");
    expect(res.out).toContain("already exists; add Web Monitor to it");
    expect(res.out).toContain("await registerWebMonitor();");
  });

  it("uses the src/ folder, keeps optional settings, and lists what is left to do", async () => {
    project({ src: true, files: { "src/proxy.ts": "export function proxy() {}\n", "amplify.yml": "version: 1\n", "src/lib/web-monitor/server.ts": "" } });
    const res = await init(dir, ["--app", "elementvape", "--env", "staging"]);
    expect(existsSync(join(dir, "src/instrumentation.ts"))).toBe(true);
    expect(existsSync(join(dir, "src/app/api/web-monitor/[...path]/route.ts"))).toBe(true);
    expect(read("src/app/layout.tsx")).toContain("<WebMonitor />");
    expect(read(".env.local")).toContain("WEB_MONITOR_APP_ID=elementvape\nWEB_MONITOR_ENV=staging\n");
    expect(res.out).toContain("Fill in WEB_MONITOR_URL and WEB_MONITOR_KEY in .env.local");
    expect(res.out).toContain("let /api/web-monitor/* through");
    expect(res.out).toContain(">> .env.production");
    expect(res.out).toContain("earlier copy of the kit");
  });

  it("writes its own package name, as published under another owner's scope", async () => {
    // The publish workflow names the GitHub package @<repository owner>/web-monitor.
    const renamed = mkdtempSync(join(tmpdir(), "wm-pkg-"));
    try {
      mkdirSync(join(renamed, "bin"));
      writeFileSync(join(renamed, "bin/web-monitor.mjs"), readFileSync(BIN));
      writeFileSync(join(renamed, "package.json"), JSON.stringify({ ...JSON.parse(readFileSync(join(PKG, "package.json"), "utf8")), name: "@acme/web-monitor" }));
      project();
      const res = await run(process.execPath, [join(renamed, "bin/web-monitor.mjs"), "init", "--no-install", "--no-env"], dir);
      expect(res.code).toBe(0);
      expect(read("instrumentation.ts")).toContain('from "@acme/web-monitor/instrumentation"');
      expect(read("app/api/web-monitor/[...path]/route.ts")).toContain('from "@acme/web-monitor/route"');
      expect(read("app/layout.tsx")).toContain('import { WebMonitor } from "@acme/web-monitor";');
      expect(read("app/layout.tsx")).not.toContain(NAME);
    } finally {
      rmSync(renamed, { recursive: true, force: true });
    }
  });

  it("refuses a folder that is not a project, and runs the deploy script", async () => {
    expect((await init(dir)).code).toBe(1);
    // Without a monitor URL the deploy report warns but never fails the deploy.
    const res = await run(process.execPath, [BIN, "mark-deploy"], dir);
    expect(res.code).toBe(0);
    expect(res.out).toMatch(/WEB_MONITOR_URL/);
  });
});

describe("built package", () => {
  it("packs only the built files, and every entry point loads", async () => {
    const res = await run("npm", ["pack", "--dry-run"], PKG);
    expect(res.code).toBe(0);
    for (const file of ["bin/web-monitor.mjs", "dist/index.js", "dist/server.js", "dist/instrumentation.js", "dist/route.js", "dist/index.d.ts", "dist/scripts/mark-deploy.mjs"]) {
      expect(res.out).toContain(`B ${file}`);
    }
    const tarball = res.out.split("\n").filter((line) => line.startsWith("npm notice"));
    expect(tarball.some((line) => line.includes("src/"))).toBe(false);

    const pkg = JSON.parse(readFileSync(join(PKG, "package.json"), "utf8"));
    expect(pkg.name).toBe(NAME);
    // Optional peers: `npx … init` must not download Next.js and React just
    // to run the setup command (sites already have both).
    for (const peer of Object.keys(pkg.peerDependencies)) expect(pkg.peerDependenciesMeta?.[peer]?.optional, peer).toBe(true);
    for (const entry of Object.values(pkg.exports as Record<string, { default?: string }>)) {
      if (typeof entry === "object") expect(existsSync(join(PKG, entry.default!))).toBe(true);
    }
    const instrumentation = await import(join(PKG, "dist/instrumentation.js"));
    expect(typeof instrumentation.register).toBe("function");
    expect(typeof instrumentation.onRequestError).toBe("function");
    const server = await import(join(PKG, "dist/server.js"));
    expect(Object.keys(server).sort()).toEqual(["currentTraceparent", "log", "recordServerError", "traceUpstream"]);
  }, 120_000);
});
