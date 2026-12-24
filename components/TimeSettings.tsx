"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { browserTimePrefs, formatChartTime, prefsLabel, zoneOffset, type Clock, type TimePrefs } from "@/lib/time";
import { searchZones } from "@/lib/time-zones";
import { useTimePrefs } from "./TimeProvider";

// The clock button in the page header: pick the time zone (searchable) and a
// 12- or 24-hour clock for the whole dashboard. Saved in this browser only.

export function TimeSettings() {
  const { prefs, setPrefs } = useTimePrefs();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [now, setNow] = useState(() => new Date());
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);

  const browser = useMemo(() => (open ? browserTimePrefs().zone : ""), [open]);
  const results = useMemo(() => (open ? searchZones(query) : []), [open, query]);

  useEffect(() => {
    if (!open) return;
    setNow(new Date());
    input.current?.focus();
    const onDown = (e: MouseEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const choose = (next: TimePrefs) => {
    setPrefs(next);
    setOpen(false);
    setQuery("");
  };
  const pickZone = (zone: string) => choose({ ...prefs, zone, auto: false });
  const pickClock = (clock: Clock) => setPrefs({ ...prefs, clock });

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") setOpen(false);
    else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => Math.min(i + 1, results.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter" && results[active]) {
      e.preventDefault();
      pickZone(results[active].zone);
    }
  };

  return (
    <div className="time-settings" ref={root} onKeyDown={onKey}>
      <button
        type="button"
        className="time-button"
        aria-haspopup="dialog"
        aria-expanded={open}
        title={`Times are shown in ${prefs.zone}${prefs.auto ? " (your browser's time zone)" : ""}`}
        onClick={() => setOpen((o) => !o)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </svg>
        <span>{prefsLabel(prefs, now)}</span>
        <svg viewBox="0 0 24 24" aria-hidden="true" className="time-chevron">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>

      {open ? (
        <div className="time-menu" role="dialog" aria-label="Time zone and clock">
          <div className="time-clock" role="radiogroup" aria-label="Clock">
            {(["12", "24"] as const).map((c) => (
              <button key={c} type="button" role="radio" aria-checked={prefs.clock === c} onClick={() => pickClock(c)}>
                {c}-hour <span className="muted">{formatChartTime(now, { ...prefs, clock: c })}</span>
              </button>
            ))}
          </div>

          <input
            ref={input}
            type="search"
            className="time-search"
            placeholder="Search city, country or zone"
            aria-label="Search time zones"
            aria-controls="time-zone-list"
            aria-activedescendant={results[active] ? `tz-${active}` : undefined}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />

          {!query ? (
            <button type="button" className={`time-browser${prefs.auto ? " selected" : ""}`} onClick={() => choose({ ...prefs, zone: browser, auto: true })}>
              <span>
                Use my browser&apos;s time zone
                <span className="muted"> · {browser.replace(/_/g, " ")}</span>
              </span>
              {prefs.auto ? <Check /> : null}
            </button>
          ) : null}

          <ul className="time-list" id="time-zone-list" role="listbox" ref={list} aria-label={query ? "Matching time zones" : "Common time zones"}>
            {results.map((z, i) => {
              const selected = !prefs.auto && prefs.zone === z.zone;
              return (
                <li
                  key={z.zone}
                  id={`tz-${i}`}
                  data-index={i}
                  role="option"
                  aria-selected={selected}
                  className={i === active ? "active" : undefined}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => pickZone(z.zone)}
                >
                  <span className="time-zone-name">
                    <span className="truncate">{z.title}</span>
                    {z.detail ? <span className="muted truncate">{z.detail}</span> : null}
                  </span>
                  <span className="time-zone-now">
                    <span>{formatChartTime(now, { ...prefs, zone: z.zone })}</span>
                    <span className="muted">{zoneOffset(z.zone, now)}</span>
                  </span>
                  <span className="time-check">{selected ? <Check /> : null}</span>
                </li>
              );
            })}
            {!results.length ? <li className="empty">No time zone matches “{query}”.</li> : null}
          </ul>
          <p className="time-note muted">Saved in this browser. Alert emails stay in UTC.</p>
        </div>
      ) : null}
    </div>
  );
}

function Check() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="time-check-icon">
      <path d="m5 12 5 5 9-10" />
    </svg>
  );
}
