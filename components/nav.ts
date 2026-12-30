// Dashboard pages, in sidebar order. Shared by the sidebar (client) and the
// page header (server), so it lives outside both.

export const NAV = [
  { href: "/", label: "Overview", icon: "overview" },
  { href: "/metrics", label: "Metrics", icon: "metrics" },
  { href: "/releases", label: "Releases", icon: "releases" },
  { href: "/issues", label: "Issues", icon: "issues" },
  { href: "/traces", label: "Traces", icon: "traces" },
  { href: "/logs", label: "Logs", icon: "logs" },
  { href: "/performance", label: "Performance", icon: "performance" },
  { href: "/devices", label: "Devices", icon: "devices" },
  { href: "/traffic", label: "Traffic", icon: "traffic" },
  { href: "/requests", label: "Requests", icon: "requests" },
  { href: "/server", label: "Server", icon: "server" },
  { href: "/actions", label: "Actions", icon: "actions" },
  { href: "/events", label: "Events", icon: "events" },
  { href: "/alerts", label: "Alerts", icon: "alerts" },
  { href: "/activity", label: "Activity", icon: "activity" },
] as const;

export type NavHref = (typeof NAV)[number]["href"];

/** The sidebar state is kept in a cookie so the server renders it without a flash. */
export const SIDEBAR_COOKIE = "web-monitor-sidebar";
