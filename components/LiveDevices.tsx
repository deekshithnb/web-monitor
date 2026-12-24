"use client";

import { useEffect, useState } from "react";
import { formatCount, formatMs, formatVital } from "@/lib/format";
import type { LiveDevices as LiveData } from "@/lib/live";
import { formatClock } from "@/lib/time";
import { useTimePrefs } from "./TimeProvider";

// "Live by device" on the Devices page: visitors on the site now, and page
// views, load time, vitals and errors per device type over the last 15
// minutes. The server renders the first figures; this asks for new ones
// every 30 seconds while the dashboard tab is visible.

const REFRESH_MS = 30_000;

const LABEL: Record<string, string> = { mobile: "Mobile", tablet: "Tablet", desktop: "Desktop", unknown: "Unknown" };

export function LiveDevices({ initial, env }: { initial: LiveData | null; env: string }) {
  const { prefs } = useTimePrefs();
  const [data, setData] = useState(initial);
  const [failed, setFailed] = useState(!initial);

  useEffect(() => {
    let stopped = false;
    const load = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const res = await fetch(`/api/live/devices?env=${encodeURIComponent(env)}`, { cache: "no-store" });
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
    const onVisible = () => document.visibilityState === "visible" && void load();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [env]);

  const visitors = data?.devices.reduce((a, d) => a + d.visitors, 0) ?? 0;

  return (
    <section className="card section" aria-live="polite">
      <h2>
        <span className="live-dot" aria-hidden="true" /> Live by device{" "}
        <span className="muted">
          {data ? `${formatCount(visitors)} ${visitors === 1 ? "visitor" : "visitors"} now · last ${data.windowMinutes} minutes · updated ${formatClock(data.at, prefs)}` : ""}
          {failed ? " · could not refresh" : ""}
        </span>
      </h2>
      {data && data.devices.some((d) => d.visitors || d.pageViews || d.errors) ? (
        <>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Device</th>
                  <th className="num" title="Active in the last 2 minutes; each open tab counts once">
                    On site now
                  </th>
                  <th className="num">Page views</th>
                  <th className="num" title="Full page load time, p75">
                    Load time
                  </th>
                  <th className="num">LCP</th>
                  <th className="num">INP</th>
                  <th className="num">CLS</th>
                  <th className="num">Errors</th>
                </tr>
              </thead>
              <tbody>
                {data.devices.map((d) => (
                  <tr key={d.device}>
                    <td>{LABEL[d.device]}</td>
                    <td className="num">
                      <strong>{formatCount(d.visitors)}</strong>
                    </td>
                    <td className="num">{formatCount(d.pageViews)}</td>
                    <td className="num">{formatMs(d.load)}</td>
                    {(["LCP", "INP", "CLS"] as const).map((name) => (
                      <td key={name} className="num">
                        {d.vitals[name].p75 === null ? (
                          <span className="muted">—</span>
                        ) : (
                          <span className={`badge ${d.vitals[name].rating}`}>{formatVital(name, d.vitals[name].p75)}</span>
                        )}
                      </td>
                    ))}
                    <td className="num">{d.errors ? <span className="badge poor">{formatCount(d.errors)}</span> : "0"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data.browsers.length ? (
            <p className="muted live-browsers">
              On site now:{" "}
              {data.browsers.map((b, i) => (
                <span key={`${b.browser}|${b.os}`}>
                  {i ? " · " : ""}
                  {b.browser} on {b.os} <strong className="num">{formatCount(b.count)}</strong>
                </span>
              ))}
            </p>
          ) : null}
        </>
      ) : (
        <p className="empty">Nobody on the site in the last {data?.windowMinutes ?? 15} minutes.</p>
      )}
    </section>
  );
}
