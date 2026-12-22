"use client";

import { useEffect, useState } from "react";
import type { LiveNow as LiveData } from "@/lib/live";

// "Live now" on the home page: visitors active in the last 2 minutes. The
// server renders the first count; this asks for a new one every 60 seconds
// while the dashboard tab is visible.

const REFRESH_MS = 60_000;

const clock = (iso: string) => new Date(iso).toISOString().slice(11, 19) + " UTC";

export function LiveNow({ initial, env }: { initial: LiveData | null; env: string }) {
  const [data, setData] = useState(initial);
  const [failed, setFailed] = useState(!initial);

  useEffect(() => {
    let stopped = false;
    const load = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const res = await fetch(`/api/live?env=${encodeURIComponent(env)}`, { cache: "no-store" });
        if (!res.ok || !res.headers.get("content-type")?.includes("json")) throw new Error(String(res.status));
        const next = (await res.json()) as LiveData;
        if (!stopped) {
          setData(next);
          setFailed(false);
        }
      } catch {
        if (!stopped) setFailed(true);
      }
    };
    const timer = setInterval(load, REFRESH_MS);
    // Coming back to the tab shows a fresh count straight away.
    const onVisible = () => document.visibilityState === "visible" && void load();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [env]);

  return (
    <section className="card live" aria-live="polite">
      <div className="live-main">
        <div className="stat-label">
          <span className="live-dot" aria-hidden="true" /> Live now
        </div>
        <div className="live-number" title="Each open tab counts once">{data ? data.total.toLocaleString("en-US") : "—"}</div>
        <div className="stat-sub">
          {data?.total === 1 ? "visitor" : "visitors"} active in the last 2 minutes
          {data ? ` · updated ${clock(data.at)}` : ""}
          {failed ? " · could not refresh" : ""}
        </div>
      </div>
      {data && data.pages.length ? (
        <div className="live-pages">
          <div className="stat-label">On these pages</div>
          <ul>
            {data.pages.map((p) => (
              <li key={p.route}>
                <span className="truncate" title={p.route}>
                  {p.route}
                </span>
                <strong className="num">{p.count.toLocaleString("en-US")}</strong>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {data && data.apps.length > 1 ? (
        <div className="live-pages">
          <div className="stat-label">By app</div>
          <ul>
            {data.apps.map((a) => (
              <li key={a.app}>
                <span className="truncate">{a.app}</span>
                <strong className="num">{a.count.toLocaleString("en-US")}</strong>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
