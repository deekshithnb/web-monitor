// Dashboard login: one password (DASHBOARD_PASSWORD) and a signed session
// cookie. Uses Web Crypto so the same code runs in proxy.ts and server actions.
// The signing key is derived from the password, so changing the password
// signs everyone out.

export const SESSION_COOKIE = "wm_session";
export const SESSION_MAX_AGE_S = 7 * 86400;

const encoder = new TextEncoder();

/** `open`: no password outside production (local development). */
export function authMode(): "open" | "password" | "misconfigured" {
  if (process.env.DASHBOARD_PASSWORD) return "password";
  return process.env.NODE_ENV === "production" ? "misconfigured" : "open";
}

function signingKey() {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(`web-monitor-session:${process.env.DASHBOARD_PASSWORD ?? ""}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

const toHex = (buf: ArrayBuffer) => Buffer.from(buf).toString("hex");

export async function createSessionToken() {
  const expires = String(Math.floor(Date.now() / 1000) + SESSION_MAX_AGE_S);
  const signature = await crypto.subtle.sign("HMAC", await signingKey(), encoder.encode(expires));
  return `${expires}.${toHex(signature)}`;
}

export async function verifySessionToken(token: string | undefined) {
  const [expires, signature] = token?.split(".") ?? [];
  if (!expires || !signature || !/^[0-9a-f]{64}$/.test(signature)) return false;
  if (Number(expires) < Date.now() / 1000) return false;
  return crypto.subtle.verify(
    "HMAC",
    await signingKey(),
    Buffer.from(signature, "hex"),
    encoder.encode(expires),
  );
}

/** Only same-site paths, so the login form cannot redirect elsewhere. */
export function safeNextPath(value: unknown) {
  return typeof value === "string" && value.startsWith("/") && !value.startsWith("//") ? value : "/";
}
