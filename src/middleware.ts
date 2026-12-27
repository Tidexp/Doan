import { getToken } from "next-auth/jwt";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

/** The session cookie is named "__Secure-…" behind HTTPS (tunnel, proxy) and has no prefix over plain HTTP. */
async function hasSession(req: NextRequest) {
  for (const secureCookie of [true, false]) {
    const token = await getToken({ req, secret: process.env.AUTH_SECRET, secureCookie });
    if (typeof token?.id === "string" && token.id) return true;
  }
  return false;
}

export default async function middleware(req: NextRequest) {
  const isLoggedIn = await hasSession(req);
  const path = req.nextUrl.pathname;
  const publicPath =
    path.startsWith("/login") ||
    path.startsWith("/api/auth") ||
    path.startsWith("/_next") ||
    path === "/favicon.ico";

  if (!isLoggedIn && !publicPath) {
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    return NextResponse.redirect(url);
  }
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|.*\\.png$).*)"],
};
