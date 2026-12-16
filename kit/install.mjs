#!/usr/bin/env node
// Copies the Web Monitor kit into a project:
//   node kit/install.mjs nextjs ../my-shop
//   node kit/install.mjs node ../my-api [lib]
//   node kit/install.mjs scripts ../any-site      (only scripts/upload-sourcemaps.mjs)
// Existing files are never overwritten; they are listed so you can merge by hand.

import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const kitDir = dirname(fileURLToPath(import.meta.url));
const [kind, target, subdir] = process.argv.slice(2);

if (!["nextjs", "node", "scripts"].includes(kind) || !target) {
  console.log(
    "Usage: node kit/install.mjs nextjs <project folder>\n" +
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
for (const [source, dest] of plan) {
  if (existsSync(dest)) {
    skipped.push(dest);
    continue;
  }
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(source, dest);
  copied.push(dest);
}

const show = (path) => {
  const rel = relative(process.cwd(), path);
  return rel && !rel.startsWith("..") ? rel : path;
};
for (const path of copied) console.log(`added    ${show(path)}`);
for (const path of skipped) console.log(`exists   ${show(path)}  (not changed; merge the kit's version by hand)`);
const section = { nextjs: "Next.js", node: "Node.js", scripts: "Source maps" }[kind];
console.log(`\nNext steps: kit/README.md, "${section}" section.`);
