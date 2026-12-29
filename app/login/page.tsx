import { redirect } from "next/navigation";
import { authMode, safeNextPath } from "@/lib/auth";
import { Logo } from "@/components/Logo";
import { monitorName } from "@/lib/config";
import { login } from "./actions";

export const metadata = { title: "Sign in" };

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
        <h1 className="login-brand">
          <Logo size={32} />
          {monitorName()}
        </h1>
        <label htmlFor="name">Your name</label>
        <input id="name" name="name" autoComplete="name" maxLength={60} required autoFocus />
        <label htmlFor="password">Dashboard password</label>
        <input id="password" name="password" type="password" autoComplete="current-password" required />
        <input type="hidden" name="next" value={safeNextPath(next)} />
        {error ? <p className="form-error">{error === "name" ? "Enter your name." : "Wrong password."}</p> : null}
        <p className="muted login-hint">Your name is shown in the activity log next to issues you resolve and alerts you change.</p>
        <button type="submit">Sign in</button>
      </form>
    </main>
  );
}
