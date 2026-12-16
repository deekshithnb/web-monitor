// Dashboard login: DASHBOARD_PASSWORD signs in as an admin, the optional
// DASHBOARD_VIEWER_PASSWORD as a read-only viewer. The signed session cookie
// holds the role and the name typed at sign-in (for the activity log). Uses
// Web Crypto so the same code runs in proxy.ts and server actions. The
// signing key is derived from the passwords, so changing one signs everyone
// out.

export const SESSION_COOKIE = "wm_session";
export const SESSION_MAX_AGE_S = 7 * 86400;

const encoder = new TextEncoder();

export type Role = "admin" | "viewer";
export type Viewer = { role: Role; name: string };

/** `open`: no password outside production (local development). */
export function authMode(): "open" | "password" | "misconfigured" {
  if (process.env.DASHBOARD_PASSWORD) return "password";
  return process.env.NODE_ENV === "production" ? "misconfigured" : "open";
}

function signingKey() {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(
      `web-monitor-session:${process.env.DASHBOARD_PASSWORD ?? ""}:${process.env.DASHBOARD_VIEWER_PASSWORD ?? ""}`,
    ),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

const toHex = (buf: ArrayBuffer) => Buffer.from(buf).toString("hex");

// Token: base64url(JSON {e: expiry in seconds, r: role, n: name}) "." hex HMAC.
export async function createSessionToken(viewer: Viewer) {
  const payload = Buffer.from(
    JSON.stringify({ e: Math.floor(Date.now() / 1000) + SESSION_MAX_AGE_S, r: viewer.role, n: viewer.name }),
  ).toString("base64url");
  const signature = await crypto.subtle.sign("HMAC", await signingKey(), encoder.encode(payload));
  return `${payload}.${toHex(signature)}`;
}

/** The signed-in viewer, or null for a missing, expired or forged token. */
export async function verifySessionToken(token: string | undefined): Promise<Viewer | null> {
  const [payload, signature] = token?.split(".") ?? [];
  if (!payload || !signature || !/^[0-9a-f]{64}$/.test(signature)) return null;
  const valid = await crypto.subtle.verify("HMAC", await signingKey(), Buffer.from(signature, "hex"), encoder.encode(payload));
  if (!valid) return null;
  try {
    const { e, r, n } = JSON.parse(Buffer.from(payload, "base64url").toString());
    if (typeof e !== "number" || e < Date.now() / 1000 || (r !== "admin" && r !== "viewer")) return null;
    return { role: r, name: typeof n === "string" ? n : "" };
  } catch {
    return null;
  }
}

/** Only same-site paths, so the login form cannot redirect elsewhere. */
export function safeNextPath(value: unknown) {
  return typeof value === "string" && value.startsWith("/") && !value.startsWith("//") ? value : "/";
}
