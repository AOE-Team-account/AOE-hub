import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { supabaseUrl, supabaseAnonKey } from "@/lib/supabase/config";
import { isPrivateSite, siteUrl } from "@/lib/site-private";
import { isOnboardingWaitPath } from "@/lib/auth/onboarding-after-sign-in";
import { onboardingState } from "@/lib/onboarding-gate";
import { safeReturnPath } from "@/lib/safe-return-path";
import { buildCsp, newNonce, GARDEN_CSP, isGardenPath } from "@/lib/security-headers";
import { forwardedForOptions } from "@/lib/client-ip";
import { oldAoeAiRedirectTarget, wwwRedirectTarget } from "@/lib/hosting-redirects";
import { isOriginLockAllowed } from "@/lib/origin-lock";

// Runs on every request (see matcher below) to refresh the Supabase auth
// session before it expires. Named `proxy` rather than `middleware` — the
// Next.js 16 convention (this project's node_modules/next has a breaking
// rename here; see the AGENTS.md note at the repo root).
export async function proxy(request: NextRequest) {
  // Cloudflare origin lock: refuse requests that did not come through
  // Cloudflare (checked before the play. address, CSP and Supabase). Off
  // until ORIGIN_LOCK_SECRET is set, so deploying this locks nobody out.
  if (!isOriginLockAllowed(request.headers)) {
    return new NextResponse("Forbidden", {
      status: 403,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
    });
  }

  const host = (request.headers.get("host") ?? "").toLowerCase();
  const oldPath =
    request.method === "GET" || request.method === "HEAD"
      ? oldAoeAiRedirectTarget(request.nextUrl.pathname, request.nextUrl.search)
      : null;
  const wwwTarget = wwwRedirectTarget(host, request.nextUrl.pathname, request.nextUrl.search);
  if (wwwTarget) return NextResponse.redirect(wwwTarget, 301);
  const privateSite = isPrivateSite();
  // The game address never handles sign-in; nothing there may touch a session.
  // (Its own security headers are set by the game route.)
  if (host.startsWith("play.")) {
    const res = NextResponse.next();
    if (privateSite) res.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
    return res;
  }

  if (oldPath) {
    // Stay on this site. Next turns a redirect to the request's own address
    // into a relative one, which also works behind the host's proxy.
    const to = new URL(oldPath, request.nextUrl.origin);
    const redirect = NextResponse.redirect(to, 301);
    if (privateSite) redirect.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
    return redirect;
  }

  // A fresh random nonce for every page view: only scripts carrying it may run.
  const nonce = newNonce();
  const proto = request.headers.get("x-forwarded-proto") ?? (host.includes("localhost") ? "http" : "https");
  const csp = isGardenPath(request.nextUrl.pathname) ? GARDEN_CSP : buildCsp(nonce, host, proto);
  // Next reads the nonce from the request's own Content-Security-Policy header
  // and puts it on its scripts. Built fresh each time so renewed sign-in
  // cookies (set below) are carried along.
  const forward = () => {
    const requestHeaders = new Headers(request.headers);
    requestHeaders.set("x-nonce", nonce);
    requestHeaders.set("Content-Security-Policy", csp);
    return NextResponse.next({ request: { headers: requestHeaders } });
  };
  let response = forward();
  // Headers the sign-in library asks us to add (so a redirect below can carry them too).
  let authHeaders: Record<string, string> = {};

  const supabase = createServerClient(
    supabaseUrl,
    supabaseAnonKey,
    {
      // Sends the real visitor address to Supabase Auth (Sb-Forwarded-For) when
      // the session is refreshed here; nothing is added if it can't be known safely.
      ...forwardedForOptions(request.headers),
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet, headers) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = forward();
          cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
          authHeaders = headers;
          Object.entries(headers).forEach(([key, value]) => response.headers.set(key, value));
        },
      },
    }
  );

  // Triggers a refresh if the session is expired; setAll above writes the
  // renewed cookies onto `response`. Must happen before any route code runs.
  const { data: claimsData } = await supabase.auth.getClaims();
  const userId = typeof claimsData?.claims?.sub === "string" ? claimsData.claims.sub : null;

  // Enforce first-time onboarding for every signed-in member without onboarded_at,
  // regardless of how they signed in (including email confirmation links) or whether
  // they type a board/settings URL directly. Uses a per-user cookie once confirmed so
  // already-onboarded members pay zero extra database round-trips.
  const p = request.nextUrl.pathname;
  const skipOnboardingCheck =
    !userId ||
    p.startsWith("/api/") ||
    p === "/blocked" ||
    p === "/garden" ||
    p.startsWith("/garden/") ||
    isOnboardingWaitPath(p);
  if (!skipOnboardingCheck && request.cookies.get("aoe_onboarded")?.value !== userId) {
    const state = await onboardingState(supabase, userId);
    if (state === "onboarded") {
      response.cookies.set("aoe_onboarded", userId, {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        maxAge: 60 * 60 * 24 * 30,
        secure: proto === "https",
      });
    } else if (state === "not-onboarded") {
      const next = safeReturnPath(p === "/" ? "/experience" : p);
      const base = siteUrl();
      const to = base ? new URL(`/onboarding?next=${encodeURIComponent(next)}`, base) : request.nextUrl.clone();
      if (!base) { to.pathname = "/onboarding"; to.search = `?next=${encodeURIComponent(next)}`; }
      const redirect = NextResponse.redirect(to);
      response.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie));
      Object.entries(authHeaders).forEach(([key, value]) => redirect.headers.set(key, value));
      redirect.headers.set("Content-Security-Policy", csp);
      if (privateSite) redirect.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
      return redirect;
    }
  }

  // "/" shows the 3D garden (a rewrite in next.config.ts). A signed-in member
  // goes straight on to the boards instead, as the old home page did.
  if (request.nextUrl.pathname === "/" && claimsData?.claims) {
    // Behind the host's proxy, nextUrl says http://localhost:3000, so use the
    // public SITE_URL when it is set.
    const base = siteUrl();
    const to = base ? new URL("/experience", base) : request.nextUrl.clone();
    if (!base) { to.pathname = "/experience"; to.search = ""; }
    const redirect = NextResponse.redirect(to);
    response.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie));
    Object.entries(authHeaders).forEach(([key, value]) => redirect.headers.set(key, value));
    response = redirect;
  }

  response.headers.set("Content-Security-Policy", csp);
  if (privateSite) response.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  return response;
}

export const config = {
  matcher: [
    // Skip static assets and image optimization — proxy is invoked on
    // every request otherwise, per the Next.js docs' own recommendation.
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
    // www.aoe.ai also redirects images and static files to aoe.ai.
    { source: "/:path*", has: [{ type: "host", value: "www\\.aoe\\.ai" }] },
  ],
};
