import { defineConfig } from "tsup";

// Builds the browser script into public/monitor.js, which Next.js serves as a
// static file. `clean` stays off: it would empty the whole public/ folder.
export default defineConfig({
  entry: { monitor: "src/monitor.ts" },
  format: ["iife"],
  globalName: "WebMonitor",
  minify: true,
  noExternal: ["web-vitals"],
  outDir: "public",
  outExtension: () => ({ js: ".js" }),
  clean: false,
});
