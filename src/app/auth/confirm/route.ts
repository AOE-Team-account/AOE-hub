import { NextResponse, type NextRequest } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { safeReturnPath } from "@/lib/safe-return-path";
import { siteUrl } from "@/lib/site-private";

// Where the links in the hub's emails land (password reset, email
// confirmation). It exchanges the link's one-time token for a sign-in, then
// sends the person on to `next`. Works both for links that carry a token_hash
// (the same device is not required) and for the standard `code` links.
export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url);
  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type") as EmailOtpType | null;
  const code = searchParams.get("code");
  const nextParam = searchParams.get("next") ?? "/";
  // Only ever go to a safe same-site path. Confirm's own fallback is "/"
  // (kept unless that value itself were unsafe).
  const next = safeReturnPath(nextParam, "/");

  const supabase = await createClient();
  let ok = false;
  if (tokenHash && type) {
    const { error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
    ok = !error;
  } else if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    ok = !error;
  }

  // Behind the host's proxy, request.url says http://localhost:3000, so use the
  // public SITE_URL when it is set.
  const base = siteUrl() || origin;
  if (ok) return NextResponse.redirect(`${base}${next}`);
  // An expired or already-used link: a password-reset link goes back to forgot password,
  // a sign-up confirmation link goes to sign-in with a clear message (Dec 18, 2026).
  const isRecovery = type === "recovery" || next.startsWith("/reset-password");
  return NextResponse.redirect(`${base}${isRecovery ? "/forgot-password" : "/login"}?expired=1`);
}
