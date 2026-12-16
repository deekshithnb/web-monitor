import type { Metadata } from "next";
import { monitorName } from "@/lib/config";
import "./globals.css";

export function generateMetadata(): Metadata {
  const name = monitorName();
  return {
    title: { default: name, template: `%s · ${name}` },
    description: "Errors, traces, logs and performance for the monitored site",
    robots: { index: false, follow: false },
  };
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
