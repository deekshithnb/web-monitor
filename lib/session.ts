import { cookies } from "next/headers";
import { authMode, SESSION_COOKIE, verifySessionToken } from "./auth";

/**
 * Server actions call this before changing data. proxy.ts already guards the
 * pages, but actions are plain POST endpoints, so they check again.
 */
export async function requireSession() {
  const mode = authMode();
  if (mode === "open") return;
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (mode === "password" && (await verifySessionToken(token))) return;
  throw new Error("Not signed in");
}
