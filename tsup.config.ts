import { defineConfig } from "tsup";

// Builds the browser script into public/monitor/v2.js, which Next.js serves
// as a static file (and at /monitor.js through a rewrite). The path carries
// the script's major version, so a v3 with breaking changes can sit beside it.
// `clean` stays off: it would empty the whole public/ folder.
export default defineConfig({
  entry: { "monitor/v2": "src/monitor.ts" },
  format: ["iife"],
  globalName: "WebMonitor",
  minify: true,
  noExternal: ["web-vitals"],
  outDir: "public",
  outExtension: () => ({ js: ".js" }),
  clean: false,
});
