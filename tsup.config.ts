import { defineConfig } from "tsup";

export default defineConfig({
  entry: { monitor: "src/monitor.ts" },
  format: ["iife"],
  globalName: "WebMonitor",
  minify: true,
  noExternal: ["web-vitals"],
  clean: true,
});
