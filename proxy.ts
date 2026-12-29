import { NextResponse, type NextRequest } from "next/server";
import { authMode, SESSION_COOKIE, verifySessionToken } from "@/lib/auth";

// Every dashboard page needs the login cookie. The matcher leaves out the
// collector endpoints, the login page and static files.
export async function proxy(req: NextRequest) {
  const mode = authMode();
  if (mode === "open") return NextResponse.next();
  if (mode === "misconfigured") {
    return new NextResponse("Set DASHBOARD_PASSWORD to use the dashboard.", { status: 503 });
  }
  if (await verifySessionToken(req.cookies.get(SESSION_COOKIE)?.value)) {
    return NextResponse.next();
  }
  const login = new URL("/login", req.url);
  const next = req.nextUrl.pathname + req.nextUrl.search;
  if (next !== "/") login.searchParams.set("next", next);
  return NextResponse.redirect(login);
}

export const config = {
  matcher: ["/((?!login|api/ingest|api/sourcemaps|api/alerts/check|api/deploys|ingest|healthz|monitor\\.js|monitor/|_next/|favicon\\.ico|icon\\.svg).*)"],
};
