import type { NextConfig } from "next";

// The collector endpoints are callable from any site that embeds the script.
const CORS_HEADERS = [
  { key: "Access-Control-Allow-Origin", value: "*" },
  { key: "Access-Control-Allow-Methods", value: "GET, POST, OPTIONS" },
  { key: "Access-Control-Allow-Headers", value: "Content-Type, X-Web-Monitor-Key" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // The Docker image runs the self-contained server Next.js builds with
  // output "standalone"; Vercel and `npm start` use the normal output.
  output: process.env.NEXT_OUTPUT === "standalone" ? "standalone" : undefined,
  // Stops Next.js from treating a lockfile in a parent folder as the root.
  turbopack: { root: process.cwd() },
  // Senders built for the prototype post to /ingest; keep that path working.
  async rewrites() {
    return [{ source: "/ingest", destination: "/api/ingest" }];
  },
  async redirects() {
    return [{ source: "/dashboard", destination: "/", permanent: false }];
  },
  async headers() {
    return [
      {
        source: "/monitor.js",
        headers: [...CORS_HEADERS, { key: "Cache-Control", value: "public, max-age=300" }],
      },
    ];
  },
};

export default nextConfig;
