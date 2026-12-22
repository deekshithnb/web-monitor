import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

// The kit's command-line scripts, run as real processes: the installer on a
// throwaway Next.js project, and the deploy and source map scripts against a
// local stand-in for the monitor.

const ROOT = join(import.meta.dirname, "../..");
const run = (script: string, args: string[], env: Record<string, string> = {}) =>
  new Promise<{ code: number; out: string }>((resolve) => {
    // A clean environment, so CI variables of the machine running the tests do not leak in.
    const childEnv: NodeJS.ProcessEnv = { NODE_ENV: "test", PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env };
    execFile(process.execPath, [join(ROOT, script), ...args], { env: childEnv, timeout: 15_000 }, (err, stdout, stderr) =>
      resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: stdout + stderr }),
    );
  });

let server: Server;
let monitorUrl = "";
let requests: { method: string; url: string; headers: IncomingMessage["headers"]; body: Buffer }[] = [];
let answer = 202;

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      requests.push({ method: req.method!, url: req.url!, headers: req.headers, body: Buffer.concat(chunks) });
      res.statusCode = answer;
      res.end(JSON.stringify({ ok: answer < 300 }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  monitorUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => {
  requests = [];
  answer = 202;
});

describe("mark-deploy.mjs", () => {
  const base = { WEB_MONITOR_URL: "", WEB_MONITOR_KEY: "k", WEB_MONITOR_APP_ID: "shop" };

  it("reads commit, branch, author and run link on GitHub Actions", async () => {
    const res = await run("kit/scripts/mark-deploy.mjs", [], {
      ...base,
      WEB_MONITOR_URL: monitorUrl,
      GITHUB_ACTIONS: "true",
      GITHUB_SHA: "9f3c2a1b7d4e6f8091a2b3c4d5e6f7a8b9c0d1e2",
      GITHUB_REF_NAME: "main",
      GITHUB_ACTOR: "deekshith",
      GITHUB_SERVER_URL: "https://github.com",
      GITHUB_REPOSITORY: "acme/shop",
      GITHUB_RUN_ID: "42",
    });
    expect(res.code).toBe(0);
    expect(requests[0].url).toBe("/api/deploys");
    expect(requests[0].headers["x-web-monitor-key"]).toBe("k");
    expect(JSON.parse(requests[0].body.toString())).toEqual({
      app: "shop",
      env: "production",
      release: "9f3c2a1b7d4e",
      commit: "9f3c2a1b7d4e6f8091a2b3c4d5e6f7a8b9c0d1e2",
      branch: "main",
      deployedBy: "deekshith",
      url: "https://github.com/acme/shop/actions/runs/42",
      provider: "github-actions",
    });
  });

  it("reads AWS Amplify builds and links the commit when the repository is known", async () => {
    await run("kit/scripts/mark-deploy.mjs", [], {
      ...base,
      WEB_MONITOR_URL: monitorUrl,
      AWS_APP_ID: "d1abc",
      AWS_BRANCH: "HP-Elementvape",
      AWS_JOB_ID: "17",
      AWS_REGION: "us-east-1",
      AWS_COMMIT_ID: "083e989d1234abcd5678",
      WEB_MONITOR_REPO_URL: "https://github.com/acme/shop",
    });
    expect(JSON.parse(requests[0].body.toString())).toMatchObject({
      release: "083e989d1234",
      branch: "HP-Elementvape",
      provider: "amplify",
      url: "https://github.com/acme/shop/commit/083e989d1234abcd5678",
    });
  });

  it("never fails a deploy unless --strict", async () => {
    answer = 401;
    const soft = await run("kit/scripts/mark-deploy.mjs", ["--release", "1.0"], { ...base, WEB_MONITOR_URL: monitorUrl });
    expect(soft.code).toBe(0);
    expect(soft.out).toContain("401");
    const strict = await run("kit/scripts/mark-deploy.mjs", ["--release", "1.0", "--strict"], { ...base, WEB_MONITOR_URL: monitorUrl });
    expect(strict.code).toBe(1);
    const missing = await run("kit/scripts/mark-deploy.mjs", [], {});
    expect(missing.code).toBe(0);
    expect(missing.out).toContain("WEB_MONITOR_URL");
  });
});

describe("upload-sourcemaps.mjs", () => {
  it("uploads each script's map gzipped and can delete the maps afterwards", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wm-maps-"));
    try {
      mkdirSync(join(dir, "chunks"));
      writeFileSync(join(dir, "chunks/app-1a2b.js"), "console.log(1);\n//# sourceMappingURL=app-1a2b.js.map");
      writeFileSync(join(dir, "chunks/app-1a2b.js.map"), JSON.stringify({ version: 3, sources: ["src/app.ts"], names: [], mappings: "AAAA" }));
      const res = await run("kit/scripts/upload-sourcemaps.mjs", ["--dir", dir, "--url-prefix", "/_next/static", "--delete"], {
        WEB_MONITOR_URL: monitorUrl,
        WEB_MONITOR_SOURCEMAP_KEY: "map-key",
        WEB_MONITOR_APP_ID: "shop",
        WEB_MONITOR_RELEASE: "2.0.0",
      });
      expect(res.code).toBe(0);
      const put = requests.find((r) => r.method === "PUT")!;
      const q = new URL(put.url, monitorUrl).searchParams;
      expect(q.get("path")).toBe("/_next/static/chunks/app-1a2b.js");
      expect(q.get("release")).toBe("2.0.0");
      expect(put.headers.authorization).toBe("Bearer map-key");
      expect(JSON.parse(gunzipSync(put.body).toString()).sources).toEqual(["src/app.ts"]);
      expect(existsSync(join(dir, "chunks/app-1a2b.js.map"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails the build only for missing settings", async () => {
    const res = await run("kit/scripts/upload-sourcemaps.mjs", ["--dir", "."], { WEB_MONITOR_URL: monitorUrl });
    expect(res.code).toBe(1);
  });
});

describe("install.mjs (Next.js)", () => {
  function nextProject() {
    const dir = mkdtempSync(join(tmpdir(), "wm-next-"));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "shop", dependencies: { next: "16.5.1" } }));
    writeFileSync(join(dir, ".gitignore"), "node_modules\n");
    mkdirSync(join(dir, "src/app"), { recursive: true });
    writeFileSync(
      join(dir, "src/app/layout.tsx"),
      'import type { Metadata } from "next";\nimport "./globals.css";\n\nexport default function RootLayout({ children }: { children: React.ReactNode }) {\n  return (\n    <html lang="en">\n      <body>{children}</body>\n    </html>\n  );\n}\n',
    );
    return dir;
  }

  it("copies the kit, writes .env.local and adds the script to the layout", async () => {
    const dir = nextProject();
    try {
      const res = await run("kit/install.mjs", ["nextjs", dir, "--url", "https://monitor.test", "--key", "secret", "--app", "shop", "--no-install"]);
      expect(res.code).toBe(0);
      for (const f of ["src/instrumentation.ts", "src/lib/web-monitor/server.ts", "src/app/api/web-monitor/ingest/route.ts", "src/app/api/web-monitor/monitor.js/route.ts", "scripts/mark-deploy.mjs"]) {
        expect(existsSync(join(dir, f)), f).toBe(true);
      }
      expect(readFileSync(join(dir, ".env.local"), "utf8")).toContain("WEB_MONITOR_URL=https://monitor.test\nWEB_MONITOR_KEY=secret\nWEB_MONITOR_APP_ID=shop");
      expect(readFileSync(join(dir, ".gitignore"), "utf8")).toContain(".env*.local");
      const layout = readFileSync(join(dir, "src/app/layout.tsx"), "utf8");
      // After the last import, including side-effect imports such as globals.css.
      expect(layout).toContain('import "./globals.css";\nimport { WebMonitorScript } from "../lib/web-monitor/WebMonitorScript";');
      expect(layout).toContain("      <body>\n        {children}\n        <WebMonitorScript />\n      </body>");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is safe to run twice and never overwrites your files", async () => {
    const dir = nextProject();
    try {
      await run("kit/install.mjs", ["nextjs", dir, "--no-install"]);
      writeFileSync(join(dir, "src/instrumentation.ts"), "// my own\n");
      const layoutBefore = readFileSync(join(dir, "src/app/layout.tsx"), "utf8");
      const envBefore = readFileSync(join(dir, ".env.local"), "utf8");
      const res = await run("kit/install.mjs", ["nextjs", dir, "--no-install"]);
      expect(readFileSync(join(dir, "src/instrumentation.ts"), "utf8")).toBe("// my own\n");
      expect(readFileSync(join(dir, "src/app/layout.tsx"), "utf8")).toBe(layoutBefore);
      expect(readFileSync(join(dir, ".env.local"), "utf8")).toBe(envBefore);
      expect(res.out).toContain("Merge kit/nextjs/instrumentation.ts");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
