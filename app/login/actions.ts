"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { recordAudit } from "@/lib/audit";
import { createSessionToken, safeNextPath, SESSION_COOKIE, SESSION_MAX_AGE_S, type Role } from "@/lib/auth";
import { safeEqual } from "@/lib/secrets";

const NAME_MAX = 60;

/** The admin password wins if both passwords happen to be the same. */
function roleFor(password: string): Role | null {
  const admin = process.env.DASHBOARD_PASSWORD;
  const viewer = process.env.DASHBOARD_VIEWER_PASSWORD;
  if (admin && safeEqual(password, admin)) return "admin";
  if (viewer && safeEqual(password, viewer)) return "viewer";
  return null;
}

export async function login(formData: FormData) {
  const password = String(formData.get("password") ?? "");
  const name = String(formData.get("name") ?? "").replace(/\s+/g, " ").trim().slice(0, NAME_MAX);
  const next = safeNextPath(formData.get("next"));
  const role = roleFor(password);

  if (!role || !name) {
    // Slows down password guessing.
    if (!role) await new Promise((resolve) => setTimeout(resolve, 500));
    const params = new URLSearchParams({ error: role ? "name" : "password" });
    if (next !== "/") params.set("next", next);
    redirect(`/login?${params}`);
  }

  (await cookies()).set(SESSION_COOKIE, await createSessionToken({ role, name }), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_MAX_AGE_S,
  });
  await recordAudit({ role, name }, "session.signed_in");
  redirect(next);
}

export async function logout() {
  (await cookies()).delete(SESSION_COOKIE);
  redirect("/login");
}
