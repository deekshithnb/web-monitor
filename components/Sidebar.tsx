"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { logout } from "@/app/login/actions";
import type { Viewer } from "@/lib/auth";
import { Logo } from "./Logo";
import { NAV, SIDEBAR_COOKIE } from "./nav";

// Left navigation. Expanded it shows icons with labels; collapsed it is an
// icon rail with a tooltip per item. On narrow screens it is always a rail,
// and the toggle opens the full menu over the page instead. The toggle is the
// brand itself: the logo on the rail, the logo and name when expanded.

const ICONS: Record<string, React.ReactNode> = {
  overview: <path d="M3 3h7v7H3zM14 3h7v7h-7zM14 14h7v7h-7zM3 14h7v7H3z" />,
  metrics: <path d="M3 3v18h18M7 15l4-4 3 3 5-6" />,
  releases: <path d="M5 21V4M5 4h12l-2.5 4L17 12H5" />,
  issues: <path d="M12 3 2 20h20L12 3zM12 10v4M12 17h.01" />,
  traces: <path d="M4 6h10M8 12h12M6 18h8" />,
  logs: <path d="M6 2h9l5 5v15H6zM14 2v6h6M9 13h7M9 17h7" />,
  performance: <path d="M4 18a9 9 0 1 1 16 0M12 14l4-4" />,
  devices: <path d="M2 5h14v10H2zM6 19h6M9 15v4M18 9h4v11h-4z" />,
  traffic: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
    </>
  ),
  requests: <path d="M7 4 3 8l4 4M3 8h14M17 20l4-4-4-4M21 16H7" />,
  server: <path d="M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01" />,
  actions: <path d="M13 2 4 14h7l-1 8 9-12h-7z" />,
  events: <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />,
  alerts: <path d="M6 9a6 6 0 1 1 12 0c0 6 3 8 3 8H3s3-2 3-8M10 21a2 2 0 0 0 4 0" />,
  activity: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  signOut: <path d="M9 21H4V3h5M16 17l5-5-5-5M21 12H9" />,
};

function Icon({ name }: { name: string }) {
  return (
    <svg className="side-icon" viewBox="0 0 24 24" aria-hidden="true">
      {ICONS[name]}
    </svg>
  );
}

const isNarrow = () => window.matchMedia("(max-width: 759px)").matches;

export function Sidebar({
  name,
  initialCollapsed,
  account,
}: {
  name: string;
  initialCollapsed: boolean;
  /** The signed-in person; null without a dashboard password. */
  account: Viewer | null;
}) {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(initialCollapsed);
  const [mobileOpen, setMobileOpen] = useState(false);
  // On narrow screens the menu is always a rail until opened, whatever the saved setting.
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 759px)");
    const update = () => setNarrow(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  if (pathname === "/login") return null;

  const toggle = () => {
    if (isNarrow()) return setMobileOpen((o) => !o);
    const next = !collapsed;
    setCollapsed(next);
    document.cookie = `${SIDEBAR_COOKIE}=${next ? "collapsed" : "expanded"}; path=/; max-age=31536000; samesite=lax`;
  };
  const active = (href: string) => (href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`));
  const open = narrow ? mobileOpen : !collapsed;
  const expandedLabel = open ? "Collapse menu" : "Expand menu";

  return (
    <>
      <aside className={`sidebar${collapsed ? " collapsed" : ""}${mobileOpen ? " mobile-open" : ""}`} aria-label="Main">
        <div className="side-top">
          <button
            type="button"
            className="side-item side-toggle"
            onClick={toggle}
            aria-label={`${name}, ${expandedLabel.toLowerCase()}`}
            aria-expanded={open}
            title={expandedLabel}
          >
            <Logo />
            <span className="side-brand-name">{name}</span>
            <span className="side-tip" aria-hidden="true">
              {expandedLabel}
            </span>
          </button>
        </div>
        <nav className="side-nav">
          {NAV.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="side-item"
              aria-current={active(item.href) ? "page" : undefined}
              onClick={() => setMobileOpen(false)}
            >
              <Icon name={item.icon} />
              <span className="side-label">{item.label}</span>
              <span className="side-tip" aria-hidden="true">
                {item.label}
              </span>
            </Link>
          ))}
        </nav>
        {account ? (
          <form action={logout} className="side-bottom">
            <div className="side-item side-account">
              <span className="side-avatar" aria-hidden="true">
                {account.name.slice(0, 1).toUpperCase() || "?"}
              </span>
              <span className="side-label">
                {account.name} <span className="muted">· {account.role === "admin" ? "Admin" : "Viewer"}</span>
              </span>
              <span className="side-tip" aria-hidden="true">
                {account.name} · {account.role === "admin" ? "Admin" : "Viewer"}
              </span>
            </div>
            <button type="submit" className="side-item">
              <Icon name="signOut" />
              <span className="side-label">Sign out</span>
              <span className="side-tip" aria-hidden="true">
                Sign out
              </span>
            </button>
          </form>
        ) : null}
      </aside>
      {mobileOpen ? <div className="side-backdrop" onClick={() => setMobileOpen(false)} aria-hidden="true" /> : null}
    </>
  );
}
