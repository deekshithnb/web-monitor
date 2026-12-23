import { cpSync } from "node:fs";
import { defineConfig } from "tsup";

// Builds the package from the Next.js kit's files (kit/nextjs), so the kit
// and the package never differ. The kit's deploy and source map scripts are
// copied to dist/scripts for `web-monitor mark-deploy` and
// `web-monitor upload-sourcemaps`.
//
// WebMonitorLoader is a client component, so it is built on its own as
// dist/client.js and the other files import that file instead of bundling it:
// bundled into a shared chunk, its "use client" line would be dropped.
const loaderAsClientFile = {
  name: "web-monitor-loader-as-client-file",
  setup(build: { onResolve: (opts: { filter: RegExp }, cb: () => { path: string; external: boolean }) => void }) {
    build.onResolve({ filter: /\/WebMonitorLoader$/ }, () => ({ path: "./client.js", external: true }));
  },
};

export default defineConfig({
  entry: {
    index: "src/index.ts",
    server: "src/server.ts",
    instrumentation: "src/instrumentation.ts",
    route: "src/route.ts",
    // The file itself: its path ends in .tsx, so the plugin below leaves it alone.
    client: "../../kit/nextjs/lib/web-monitor/WebMonitorLoader.tsx",
  },
  format: ["esm"],
  target: "node20",
  dts: true,
  splitting: true,
  clean: true,
  external: ["next", "react", /^@opentelemetry\//],
  esbuildPlugins: [loaderAsClientFile],
  esbuildOptions: (options) => {
    options.jsx = "automatic";
  },
  onSuccess: async () => {
    cpSync("../../kit/scripts", "dist/scripts", { recursive: true });
  },
});
