"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { countryFlag, countryName } from "@/lib/geo";
import type { LiveNow as LiveData } from "@/lib/live";
import { formatClock } from "@/lib/time";
import { useTimePrefs } from "./TimeProvider";

const DEVICE_LABEL = { mobile: "Mobile", tablet: "Tablet", desktop: "Desktop", unknown: "Unknown" } as const;

// "Live now" on the home page: visitors active in the last 2 minutes. The
// server renders the first count; this asks for a new one every 60 seconds
// while the dashboard tab is visible.

const REFRESH_MS = 60_000;

export function LiveNow({ initial, env }: { initial: LiveData | null; env: string }) {
  const { prefs } = useTimePrefs();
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
          {data ? ` · updated ${formatClock(data.at, prefs)}` : ""}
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
      {data && data.total ? (
        <div className="live-pages">
          <div className="stat-label">
            By device · <Link href="/devices">details</Link>
          </div>
          <ul>
            {(Object.entries(data.devices) as [keyof typeof DEVICE_LABEL, number][])
              .filter(([, n]) => n > 0)
              .map(([device, n]) => (
                <li key={device}>
                  <span>{DEVICE_LABEL[device]}</span>
                  <strong className="num">{n.toLocaleString("en-US")}</strong>
                </li>
              ))}
          </ul>
        </div>
      ) : null}
      {data && data.countries?.length ? (
        <div className="live-pages">
          <div className="stat-label">
            By country · <Link href="/traffic">details</Link>
          </div>
          <ul>
            {data.countries.map((c) => (
              <li key={c.country}>
                <span className="truncate">
                  <span aria-hidden="true">{countryFlag(c.country)}</span> {countryName(c.country)}
                </span>
                <strong className="num">{c.count.toLocaleString("en-US")}</strong>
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
