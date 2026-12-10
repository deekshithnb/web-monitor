import { redirect } from "next/navigation";
import { authMode, safeNextPath } from "@/lib/auth";
import { login } from "./actions";

export const metadata = { title: "Sign in · Web Monitor" };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; next?: string }>;
}) {
  if (authMode() === "open") redirect("/");
  const { error, next } = await searchParams;

  return (
    <main className="login">
      <form action={login} className="card login-card">
        <h1>Web Monitor</h1>
        <label htmlFor="password">Dashboard password</label>
        <input id="password" name="password" type="password" autoComplete="current-password" required autoFocus />
        <input type="hidden" name="next" value={safeNextPath(next)} />
        {error ? <p className="form-error">Wrong password.</p> : null}
        <button type="submit">Sign in</button>
      </form>
    </main>
  );
}
