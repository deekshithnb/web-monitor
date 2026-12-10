"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createSessionToken, safeNextPath, SESSION_COOKIE, SESSION_MAX_AGE_S } from "@/lib/auth";
import { safeEqual } from "@/lib/secrets";

export async function login(formData: FormData) {
  const password = String(formData.get("password") ?? "");
  const next = safeNextPath(formData.get("next"));
  const expected = process.env.DASHBOARD_PASSWORD;

  if (!expected || !safeEqual(password, expected)) {
    // Slows down password guessing.
    await new Promise((resolve) => setTimeout(resolve, 500));
    const params = new URLSearchParams({ error: "1" });
    if (next !== "/") params.set("next", next);
    redirect(`/login?${params}`);
  }

  (await cookies()).set(SESSION_COOKIE, await createSessionToken(), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_MAX_AGE_S,
  });
  redirect(next);
}

export async function logout() {
  (await cookies()).delete(SESSION_COOKIE);
  redirect("/login");
}
