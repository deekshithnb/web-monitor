import { cpSync } from "node:fs";
import { defineConfig } from "tsup";

// Builds the package from the Next.js kit's files (kit/nextjs), so the kit
// and the package never differ. The kit's deploy and source map scripts are
// copied to dist/scripts for `web-monitor mark-deploy` and
// `web-monitor upload-sourcemaps`.
export default defineConfig({
  entry: {
    index: "src/index.ts",
    server: "src/server.ts",
    instrumentation: "src/instrumentation.ts",
    route: "src/route.ts",
  },
  format: ["esm"],
  target: "node20",
  dts: true,
  splitting: true,
  clean: true,
  external: ["next", "react", /^@opentelemetry\//],
  esbuildOptions: (options) => {
    options.jsx = "automatic";
  },
  onSuccess: async () => {
    cpSync("../../kit/scripts", "dist/scripts", { recursive: true });
  },
});
