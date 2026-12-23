#!/usr/bin/env node
// Web Monitor for Next.js:
//   npx @deekshithnb/web-monitor init [--url <monitor URL>] [--key <ingest key>] [--app <app id>] [--env <environment>]
//                                [--no-install] [--no-env] [--no-layout]
//   npx web-monitor mark-deploy [options]        reports a deploy (after the package is installed)
//   npx web-monitor upload-sourcemaps [options]  uploads browser source maps
//
// init sets up the Next.js project in the current folder (or --dir):
//   - installs this package with the project's package manager
//   - creates instrumentation.ts and app/api/web-monitor/[...path]/route.ts, one line each
//   - adds <WebMonitor /> to the root layout
//   - writes the settings to .env.production, a file you commit: Next.js reads
//     it at build time and when the server runs, so hosts such as AWS Amplify
//     (whose console variables reach only the build) need no other setup
// It never overwrites a file; what it cannot do safely is listed at the end.

import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const self = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));
const NAME = self.name;

const [command, ...rest] = process.argv.slice(2);

if (command === "mark-deploy" || command === "upload-sourcemaps") {
  // The scripts read their options from process.argv.slice(2).
  process.argv.splice(2, 1);
  await import(pathToFileURL(join(packageDir, "dist", "scripts", `${command}.mjs`)).href);
} else if (command === "init") {
  await init(rest);
} else {
  console.log(
    `Usage: npx ${NAME} init [--url <monitor URL>] [--key <ingest key>] [--app <app id>] [--env <environment>]\n` +
      "                              [--dir <project folder>] [--no-install] [--no-env] [--no-layout]\n" +
      "       npx web-monitor mark-deploy [options]\n" +
      "       npx web-monitor upload-sourcemaps [options]",
  );
  process.exit(command ? 1 : 0);
}

async function init(args) {
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith("--no-")) flags[args[i].slice(5)] = false;
    else if (args[i].startsWith("--")) flags[args[i].slice(2)] = args[++i] ?? "";
  }

  const projectDir = resolve(flags.dir ?? ".");
  const pkgFile = join(projectDir, "package.json");
  if (!existsSync(pkgFile)) {
    console.error(`No package.json in ${projectDir}. Run this in your Next.js project.`);
    process.exit(1);
  }
  const pkg = JSON.parse(readFileSync(pkgFile, "utf8"));
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  if (!deps.next) console.warn(`warning  ${pkgFile} does not list next; this package is for Next.js App Router sites`);

  // Apps with a src/ folder keep app/ and instrumentation.ts in it.
  const root = existsSync(join(projectDir, "src", "app")) ? join(projectDir, "src") : projectDir;
  const ts = existsSync(join(projectDir, "tsconfig.json"));
  const ext = ts ? "ts" : "js";
  const show = (path) => relative(process.cwd(), path) || path;
  const todo = [];

  // 1. The package itself.
  if (flags.install !== false && !deps[NAME]) {
    const lock = (name) => existsSync(join(projectDir, name));
    const [cmd, ...cmdArgs] = lock("pnpm-lock.yaml")
      ? ["pnpm", "add"]
      : lock("yarn.lock")
        ? ["yarn", "add"]
        : lock("bun.lock") || lock("bun.lockb")
          ? ["bun", "add"]
          : ["npm", "install"];
    const spec = flags.package ?? `${NAME}@^${self.version}`;
    console.log(`${cmd} ${[...cmdArgs, spec].join(" ")}`);
    const result = spawnSync(cmd, [...cmdArgs, spec], { cwd: projectDir, stdio: "inherit", shell: process.platform === "win32" });
    if (result.status !== 0) todo.push(`Install the package: ${cmd} ${[...cmdArgs, spec].join(" ")}`);
  }

  // 2. instrumentation.ts: server errors and request traces.
  const instrumentationLine = `export { register, onRequestError } from "${NAME}/instrumentation";\n`;
  const existing = ["ts", "js", "mjs"].map((e) => join(root, `instrumentation.${e}`)).find((f) => existsSync(f));
  if (!existing) {
    const file = join(root, `instrumentation.${ext}`);
    writeFileSync(file, `// Web Monitor: server errors and request traces.\n${instrumentationLine}`);
    console.log(`added    ${show(file)}`);
  } else if (readFileSync(existing, "utf8").includes(`${NAME}/instrumentation`)) {
    console.log(`exists   ${show(existing)} already starts Web Monitor`);
  } else {
    todo.push(
      `${show(existing)} already exists; add Web Monitor to it:\n` +
        `       import { register as registerWebMonitor, onRequestError } from "${NAME}/instrumentation";\n` +
        "       export { onRequestError };   // or call it from your own onRequestError\n" +
        "       // and inside your register():  await registerWebMonitor();",
    );
  }

  // 3. One route for the browser script and its data.
  const route = join(root, "app", "api", "web-monitor", "[...path]", `route.${ext}`);
  if (existsSync(route)) {
    console.log(`exists   ${show(route)}`);
  } else {
    mkdirSync(dirname(route), { recursive: true });
    writeFileSync(route, `// Web Monitor: serves the browser script and forwards its data with the ingest key.\nexport { GET, POST } from "${NAME}/route";\n`);
    console.log(`added    ${show(route)}`);
  }

  // 4. The browser script in the root layout.
  if (flags.layout !== false) addToLayout(root, show, todo);

  // 5. Settings.
  if (flags.env !== false) await writeEnv(projectDir, flags, pkg, show, todo);

  // Earlier copies of the kit, and things to check by hand.
  const oldKit = [join(root, "lib", "web-monitor"), join(root, "app", "api", "web-monitor", "ingest"), join(root, "app", "api", "web-monitor", "monitor.js")].filter(existsSync);
  if (oldKit.length) {
    todo.push(
      `This project has an earlier copy of the kit (${oldKit.map(show).join(", ")}). Change its imports to "${NAME}" and "${NAME}/server", then delete those folders`,
    );
  }
  const proxy = ["proxy.ts", "proxy.js", "middleware.ts", "middleware.js"].map((f) => join(root, f)).find((f) => existsSync(f));
  if (proxy) {
    todo.push(`${show(proxy)}: if it requires sign-in or rewrites /api/*, let /api/web-monitor/* through`);
  }
  todo.push("Commit .env.production with the other files. Nothing to set on your host: variables set there still take precedence");

  console.log("\nStill to do:");
  todo.forEach((item, i) => console.log(`  ${i + 1}. ${item}`));
  console.log(`\nTo try it locally: npm run build && npm start (next dev does not read .env.production), open a few pages and check the monitor's dashboard.`);
}

function addToLayout(root, show, todo) {
  const layout = ["layout.tsx", "layout.jsx", "layout.js"].map((f) => join(root, "app", f)).find((f) => existsSync(f));
  const manual = `Add <WebMonitor /> inside <body> of the root layout (import { WebMonitor } from "${NAME}")`;
  if (!layout) return todo.push(manual);
  const source = readFileSync(layout, "utf8");
  if (/<WebMonitor(Script)?\b/.test(source)) return console.log(`exists   ${show(layout)} already renders the script`);

  // Exactly one </body>, on its own line or on the <body> line
  // (create-next-app writes <body ...>{children}</body>).
  const imports = [...source.matchAll(/^import\s(?:[^;'"]*?\sfrom\s*)?["'][^"']+["'];?[ \t]*$/gm)];
  if (source.split("</body>").length !== 2 || !imports.length) return todo.push(`${manual}; could not find a single </body> in ${show(layout)}`);

  const lines = source.split("\n");
  const i = lines.findIndex((line) => line.includes("</body>"));
  const indent = lines[i].match(/^[ \t]*/)[0];
  const oneLine = lines[i].match(/^([ \t]*)(<body\b[^>]*>)(.*)<\/body>(.*)$/);
  if (/^[ \t]*<\/body>/.test(lines[i])) {
    lines.splice(i, 0, `${indent}  <WebMonitor />`);
  } else if (oneLine) {
    const inner = oneLine[3].trim();
    lines.splice(i, 1, `${indent}${oneLine[2]}`, ...(inner ? [`${indent}  ${inner}`] : []), `${indent}  <WebMonitor />`, `${indent}</body>${oneLine[4]}`);
  } else {
    lines[i] = lines[i].replace("</body>", "<WebMonitor /></body>");
  }
  let next = lines.join("\n");
  const lastImport = [...next.matchAll(/^import\s(?:[^;'"]*?\sfrom\s*)?["'][^"']+["'];?[ \t]*$/gm)].at(-1);
  const at = lastImport.index + lastImport[0].length;
  next = `${next.slice(0, at)}\nimport { WebMonitor } from "${NAME}";${next.slice(at)}`;
  writeFileSync(layout, next);
  console.log(`updated  ${show(layout)}  (<WebMonitor /> before </body>)`);
}

async function writeEnv(projectDir, flags, pkg, show, todo) {
  const file = join(projectDir, ".env.production");
  const current = existsSync(file) ? readFileSync(file, "utf8") : "";
  // NEXT_PUBLIC_WEB_MONITOR_* are the names of earlier kit versions, which still work.
  const value = (name) =>
    [name, name.replace("WEB_MONITOR_", "NEXT_PUBLIC_WEB_MONITOR_")]
      .map((n) => current.match(new RegExp(`^\\s*${n}\\s*=(.*)$`, "m"))?.[1].trim())
      .find((v) => v !== undefined);

  const ask = process.stdin.isTTY && process.stdout.isTTY ? createInterface({ input: process.stdin, output: process.stdout }) : null;
  const prompt = async (name, question) => {
    if (flags[name] !== undefined) return flags[name];
    return ask ? (await ask.question(question)).trim() : "";
  };
  const add = [];
  if (value("WEB_MONITOR_URL") === undefined) add.push(["WEB_MONITOR_URL", (await prompt("url", "Monitor URL (e.g. https://monitor.example.com): ")).replace(/\/$/, "")]);
  if (value("WEB_MONITOR_KEY") === undefined) add.push(["WEB_MONITOR_KEY", await prompt("key", "Ingest key: ")]);
  ask?.close();
  // Optional: the app ID defaults to the package.json name, the environment to NODE_ENV.
  if (flags.app && value("WEB_MONITOR_APP_ID") === undefined) add.push(["WEB_MONITOR_APP_ID", flags.app]);
  if (flags.env && value("WEB_MONITOR_ENV") === undefined) add.push(["WEB_MONITOR_ENV", flags.env]);

  if (add.length) {
    const block =
      `${current ? (current.endsWith("\n") ? "\n" : "\n\n") : ""}# Web Monitor. Committed with the code; the key only lets the site send data, not read it.\n` +
      add.map(([name, v]) => `${name}=${v}`).join("\n") +
      "\n";
    appendFileSync(file, block);
    console.log(`updated  ${show(file)}  (${add.map(([name]) => name).join(", ")})`);
  }
  const written = readFileSync(file, "utf8");
  const empty = ["WEB_MONITOR_URL", "WEB_MONITOR_KEY"].filter((name) => !written.match(new RegExp(`^\\s*${name}\\s*=(.*)$`, "m"))?.[1].trim());
  if (empty.length) todo.push(`Fill in ${empty.join(" and ")} in .env.production`);
  if (!flags.app && !process.env.WEB_MONITOR_APP_ID && pkg.name) {
    console.log(`app id   ${pkg.name.replace(/^@[^/]+\//, "")} (from package.json; set WEB_MONITOR_APP_ID to change it)`);
  }

  // The file must reach the build, so git must not ignore it. create-next-app
  // ignores ".env*"; an exception after it lets this one file through.
  const gitignore = join(projectDir, ".gitignore");
  const rules = existsSync(gitignore) ? readFileSync(gitignore, "utf8") : "";
  const ignored = /^[ \t]*\/?\.env(\*|\.\*|\.production)[ \t]*$/m.test(rules) && !/^[ \t]*!\/?\.env\.production[ \t]*$/m.test(rules);
  if (ignored) {
    writeFileSync(gitignore, `${rules.replace(/\n?$/, "\n")}# Web Monitor settings, committed on purpose\n!.env.production\n`);
    console.log(`updated  ${show(gitignore)}  (!.env.production, so the file is committed)`);
  }
}
