#!/usr/bin/env node
// Copies the Web Monitor kit into a project:
//   node kit/install.mjs nextjs ../my-shop [--url <monitor URL> --key <ingest key> --app <app id>]
//   node kit/install.mjs node ../my-api [lib]
//   node kit/install.mjs scripts ../any-site      (only scripts/upload-sourcemaps.mjs)
// Existing files are never overwritten; they are listed so you can merge by hand.
//
// For Next.js it also does the rest of the setup, each part skippable:
//   - installs the OpenTelemetry packages with the project's package manager (--no-install)
//   - adds the WEB_MONITOR_* settings to .env.local, only those not set yet (--no-env)
//   - adds <WebMonitorScript /> to the root layout when it can do so safely (--no-layout)
// and warns about the parts it leaves to you (proxy.ts, an existing instrumentation.ts).

import { spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const kitDir = dirname(fileURLToPath(import.meta.url));

const positional = [];
const flags = {};
for (let i = 2; i < process.argv.length; i++) {
  const arg = process.argv[i];
  if (arg.startsWith("--no-")) flags[arg.slice(5)] = false;
  else if (arg.startsWith("--")) flags[arg.slice(2)] = process.argv[++i] ?? "";
  else positional.push(arg);
}
const [kind, target, subdir] = positional;

if (!["nextjs", "node", "scripts"].includes(kind) || !target) {
  console.log(
    "Usage: node kit/install.mjs nextjs <project folder> [--url <monitor URL>] [--key <ingest key>] [--app <app id>] [--env <environment>]\n" +
      "                                  [--no-install] [--no-env] [--no-layout]\n" +
      "       node kit/install.mjs node <project folder> [folder inside it, default lib]\n" +
      "       node kit/install.mjs scripts <project folder>",
  );
  process.exit(1);
}
const projectDir = resolve(target);
if (!existsSync(join(projectDir, "package.json"))) {
  console.error(`No package.json in ${projectDir}`);
  process.exit(1);
}

const files = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });

const show = (path) => {
  const rel = relative(process.cwd(), path);
  return rel && !rel.startsWith("..") ? rel : path;
};

// Next.js apps with a src/ folder keep instrumentation.ts, app/ and lib/ in it.
const destRoot =
  kind === "nextjs"
    ? existsSync(join(projectDir, "src", "app")) ? join(projectDir, "src") : projectDir
    : join(projectDir, subdir ?? "lib");

// Every kind also gets the build-pipeline scripts (source map upload) in <project>/scripts.
const plan = [
  ...(kind === "scripts" ? [] : files(join(kitDir, kind))).map((source) => [
    source,
    join(destRoot, relative(join(kitDir, kind), source)),
  ]),
  ...files(join(kitDir, "scripts")).map((source) => [source, join(projectDir, "scripts", relative(join(kitDir, "scripts"), source))]),
];

const copied = [];
const skipped = [];
let unchanged = 0;
for (const [source, dest] of plan) {
  if (existsSync(dest)) {
    // Already installed from this kit version: nothing to merge.
    if (readFileSync(dest).equals(readFileSync(source))) unchanged++;
    else skipped.push(dest);
    continue;
  }
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(source, dest);
  copied.push(dest);
}
for (const path of copied) console.log(`added    ${show(path)}`);
for (const path of skipped) console.log(`exists   ${show(path)}  (not changed; merge the kit's version by hand)`);
if (unchanged) console.log(`${unchanged} kit file(s) already installed`);

const todo = [];
if (kind === "nextjs") {
  if (flags.install !== false) installPackages();
  if (flags.env !== false) writeEnv();
  if (flags.layout !== false) addScriptToLayout();
  checkLeftovers();
}

if (todo.length) {
  console.log("\nStill to do:");
  todo.forEach((item, i) => console.log(`  ${i + 1}. ${item}`));
}
const section = { nextjs: "Next.js", node: "Node.js", scripts: "Source maps" }[kind];
console.log(`\nDetails: kit/README.md, "${section}" section.`);

// ---------------------------------------------------------------------------

function installPackages() {
  const packages = ["@opentelemetry/api@^1.9.1", "@opentelemetry/sdk-trace@^2.11.0", "@opentelemetry/context-async-hooks@^2.11.0"];
  const pkg = JSON.parse(readFileSync(join(projectDir, "package.json"), "utf8"));
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const missing = packages.filter((p) => !deps[p.slice(0, p.lastIndexOf("@"))]);
  if (!missing.length) return console.log("packages already installed");

  const lock = (name) => existsSync(join(projectDir, name));
  const [cmd, ...args] = lock("pnpm-lock.yaml")
    ? ["pnpm", "add"]
    : lock("yarn.lock")
      ? ["yarn", "add"]
      : lock("bun.lock") || lock("bun.lockb")
        ? ["bun", "add"]
        : ["npm", "install"];
  console.log(`\n${cmd} ${[...args, ...missing].join(" ")}`);
  const result = spawnSync(cmd, [...args, ...missing], { cwd: projectDir, stdio: "inherit", shell: process.platform === "win32" });
  if (result.status !== 0) todo.push(`Install the packages: ${cmd} ${[...args, ...missing].join(" ")}`);
}

function writeEnv() {
  const file = join(projectDir, ".env.local");
  const current = existsSync(file) ? readFileSync(file, "utf8") : "";
  // Projects set up with an earlier kit use NEXT_PUBLIC_WEB_MONITOR_APP_ID / _ENV, which still work.
  const names = (name) => [name, name.replace("WEB_MONITOR_", "NEXT_PUBLIC_WEB_MONITOR_")];
  const has = (name) => names(name).some((n) => new RegExp(`^\\s*${n}\\s*=`, "m").test(current));
  const values = {
    WEB_MONITOR_URL: flags.url ?? "",
    WEB_MONITOR_KEY: flags.key ?? "",
    WEB_MONITOR_APP_ID: flags.app ?? "",
    WEB_MONITOR_ENV: flags.env ?? "",
  };
  const add = Object.entries(values).filter(([name]) => !has(name));
  if (add.length) {
    const block =
      `${current ? (current.endsWith("\n") ? "\n" : "\n\n") : ""}# Web Monitor (kit/README.md). Set the same values on your host for production.\n` +
      add.map(([name, value]) => `${name}=${value}`).join("\n") +
      "\n";
    appendFileSync(file, block);
    console.log(`updated  ${show(file)}  (${add.map(([name]) => name).join(", ")})`);
  }
  const written = readFileSync(file, "utf8");
  const empty = ["WEB_MONITOR_URL", "WEB_MONITOR_KEY", "WEB_MONITOR_APP_ID"].filter(
    (name) => !names(name).some((n) => written.match(new RegExp(`^\\s*${n}\\s*=(.*)$`, "m"))?.[1].trim()),
  );
  if (empty.length) todo.push(`Fill in ${empty.join(", ")} in .env.local`);

  // The key is a secret: make sure git ignores the file.
  const gitignore = join(projectDir, ".gitignore");
  const ignored = existsSync(gitignore) && /^\s*\.env(\*|\.local|\*\.local)?\s*$/m.test(readFileSync(gitignore, "utf8"));
  if (!ignored) {
    writeFileSync(gitignore, `${existsSync(gitignore) ? readFileSync(gitignore, "utf8").replace(/\n?$/, "\n") : ""}.env*.local\n`);
    console.log(`updated  ${show(gitignore)}  (.env*.local)`);
  }
  todo.push("On your host (production), set WEB_MONITOR_URL, WEB_MONITOR_KEY and WEB_MONITOR_APP_ID");
}

function addScriptToLayout() {
  const layout = ["layout.tsx", "layout.jsx", "layout.js"].map((f) => join(destRoot, "app", f)).find((f) => existsSync(f));
  const manual = "Add <WebMonitorScript /> inside <body> of the root layout (import it from lib/web-monitor/WebMonitorScript)";
  if (!layout) return todo.push(manual);
  const source = readFileSync(layout, "utf8");
  if (source.includes("WebMonitorScript")) return console.log(`exists   ${show(layout)} already renders <WebMonitorScript />`);

  // Exactly one </body>, either on its own line or on the <body> line
  // (create-next-app writes <body>{children}</body>).
  const closes = source.split("</body>").length - 1;
  const imports = [...source.matchAll(/^import\s(?:[^;'"]*?\sfrom\s*)?["'][^"']+["'];?[ \t]*$/gm)];
  if (closes !== 1 || !imports.length) return todo.push(`${manual}; could not find a single </body> in ${show(layout)}`);

  const lines = source.split("\n");
  const i = lines.findIndex((line) => line.includes("</body>"));
  const indent = lines[i].match(/^[ \t]*/)[0];
  const oneLine = lines[i].match(/^([ \t]*)(<body\b[^>]*>)(.*)<\/body>(.*)$/);
  if (/^[ \t]*<\/body>/.test(lines[i])) {
    lines.splice(i, 0, `${indent}  <WebMonitorScript />`);
  } else if (oneLine) {
    const inner = oneLine[3].trim();
    lines.splice(i, 1, `${indent}${oneLine[2]}`, ...(inner ? [`${indent}  ${inner}`] : []), `${indent}  <WebMonitorScript />`, `${indent}</body>${oneLine[4]}`);
  } else {
    lines[i] = lines[i].replace("</body>", "<WebMonitorScript /></body>");
  }
  let next = lines.join("\n");

  const importLine = 'import { WebMonitorScript } from "../lib/web-monitor/WebMonitorScript";';
  const lastImport = [...next.matchAll(/^import\s(?:[^;'"]*?\sfrom\s*)?["'][^"']+["'];?[ \t]*$/gm)].at(-1);
  const at = lastImport.index + lastImport[0].length;
  next = next.slice(0, at) + `\n${importLine}` + next.slice(at);
  writeFileSync(layout, next);
  console.log(`updated  ${show(layout)}  (<WebMonitorScript /> before </body>)`);
  if (!layout.endsWith(".tsx") && !existsSync(join(projectDir, "tsconfig.json"))) {
    todo.push("The kit is TypeScript: run `next dev` once and let Next.js set up TypeScript for this JavaScript project");
  }
}

function checkLeftovers() {
  const instrumentation = join(destRoot, "instrumentation.ts");
  if (skipped.includes(instrumentation)) {
    todo.push(`Merge kit/nextjs/instrumentation.ts (register() and onRequestError) into your ${show(instrumentation)}`);
  }
  const proxy = ["proxy.ts", "proxy.js", "middleware.ts", "middleware.js"].map((f) => join(destRoot, f)).find((f) => existsSync(f));
  if (proxy) {
    todo.push(
      `${show(proxy)}: if it requires sign-in or rewrites /api/*, let /api/web-monitor/* through, e.g. matcher: ["/((?!api/web-monitor|_next/static|_next/image|favicon.ico).*)"]`,
    );
  }
}
