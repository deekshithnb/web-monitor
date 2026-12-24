import { cookies } from "next/headers";
import { cache } from "react";
import { parseTimePrefs, TIME_COOKIE } from "./time";

/** The viewer's time zone and clock from their cookie, read once per request. */
export const getTimePrefs = cache(async () => {
  const value = (await cookies()).get(TIME_COOKIE)?.value;
  return { prefs: parseTimePrefs(value), stored: value !== undefined };
});
