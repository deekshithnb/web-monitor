import type { Metadata } from "next";
import { cookies } from "next/headers";
import { SIDEBAR_COOKIE } from "@/components/nav";
import { Sidebar } from "@/components/Sidebar";
import { authMode } from "@/lib/auth";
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

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const collapsed = (await cookies()).get(SIDEBAR_COOKIE)?.value === "collapsed";
  return (
    <html lang="en">
      <body>
        <div className="app">
          <Sidebar name={monitorName()} initialCollapsed={collapsed} showSignOut={authMode() === "password"} />
          <div className="app-main">{children}</div>
        </div>
      </body>
    </html>
  );
}
