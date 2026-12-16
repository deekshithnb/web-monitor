import { cookies } from "next/headers";
import { authMode, SESSION_COOKIE, verifySessionToken, type Viewer } from "./auth";

/** Without a password (local development) everyone is an admin. */
const LOCAL: Viewer = { role: "admin", name: "Local" };

export async function currentViewer(): Promise<Viewer | null> {
  const mode = authMode();
  if (mode === "open") return LOCAL;
  if (mode !== "password") return null;
  return verifySessionToken((await cookies()).get(SESSION_COOKIE)?.value);
}

/**
 * Server actions call these before changing data. proxy.ts already guards the
 * pages, but actions are plain POST endpoints, so they check again.
 */
export async function requireSession() {
  const viewer = await currentViewer();
  if (!viewer) throw new Error("Not signed in");
  return viewer;
}

/** Changes (issue status, alert settings) need the admin password. */
export async function requireAdmin() {
  const viewer = await requireSession();
  if (viewer.role !== "admin") throw new Error("Read-only access: sign in with the admin password to make changes");
  return viewer;
}

export const canEdit = async () => (await currentViewer())?.role === "admin";
