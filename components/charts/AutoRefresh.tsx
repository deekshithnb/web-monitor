"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

// Re-renders the page on a timer, like Grafana's refresh picker. The choice
// is remembered in this browser only.

const OPTIONS = [
  { label: "Off", ms: 0 },
  { label: "10s", ms: 10_000 },
  { label: "30s", ms: 30_000 },
  { label: "1m", ms: 60_000 },
  { label: "5m", ms: 300_000 },
];
const KEY = "web-monitor-refresh";

export function AutoRefresh() {
  const router = useRouter();
  const [ms, setMs] = useState(0);

  useEffect(() => {
    try {
      const saved = Number(localStorage.getItem(KEY));
      if (OPTIONS.some((o) => o.ms === saved)) setMs(saved);
    } catch {}
  }, []);

  useEffect(() => {
    if (!ms) return;
    const id = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, ms);
    return () => clearInterval(id);
  }, [ms, router]);

  return (
    <label>
      <span className="muted">Refresh</span>
      <select
        value={ms}
        onChange={(e) => {
          const next = Number(e.target.value);
          setMs(next);
          try {
            localStorage.setItem(KEY, String(next));
          } catch {}
        }}
      >
        {OPTIONS.map((o) => (
          <option key={o.ms} value={o.ms}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}
