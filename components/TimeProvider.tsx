"use client";

import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { browserTimePrefs, DEFAULT_TIME_PREFS, formatDateTime, serializeTimePrefs, TIME_COOKIE, type TimePrefs } from "@/lib/time";

// The viewer's time zone and clock for every client component, starting from
// the cookie the server read so the first render matches. Without a cookie,
// or when following the browser and the browser's zone changed (travel), it
// switches to the browser's settings once after loading.

const TimeContext = createContext<{ prefs: TimePrefs; setPrefs: (p: TimePrefs) => void }>({
  prefs: DEFAULT_TIME_PREFS,
  setPrefs: () => {},
});

const YEAR_SECONDS = 365 * 86400;

export function TimeProvider({ initial, stored, children }: { initial: TimePrefs; stored: boolean; children: React.ReactNode }) {
  const router = useRouter();
  const [prefs, setState] = useState(initial);

  const setPrefs = useCallback(
    (next: TimePrefs) => {
      setState(next);
      document.cookie = `${TIME_COOKIE}=${encodeURIComponent(serializeTimePrefs(next))}; Path=/; Max-Age=${YEAR_SECONDS}; SameSite=Lax`;
      // Charts drawn on the server pick up the new labels.
      router.refresh();
    },
    [router],
  );

  useEffect(() => {
    const browser = browserTimePrefs();
    if (!stored) setPrefs(browser);
    else if (initial.auto && initial.zone !== browser.zone) setPrefs({ ...initial, zone: browser.zone });
  }, [stored, initial, setPrefs]);

  return <TimeContext.Provider value={{ prefs, setPrefs }}>{children}</TimeContext.Provider>;
}

export const useTimePrefs = () => useContext(TimeContext);

/** A date and time in the viewer's time zone and clock. */
export function Time({ at }: { at: Date | string | number }) {
  const { prefs } = useTimePrefs();
  const d = at instanceof Date ? at : new Date(at);
  return <time dateTime={d.toISOString()}>{formatDateTime(d, prefs)}</time>;
}
