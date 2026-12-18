import { NextResponse } from "next/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { clientIp } from "@/lib/client-ip";
import { countryForIp } from "@/lib/geo/country";
import { AGE_GATE_COOKIE, AGE_GATE_COOKIE_MAX_AGE_S, ageCheckOutcome } from "@/lib/age";
import { refuseCrossSite } from "@/lib/origin-guard";

export const runtime = "nodejs";

// Step 1 of sign-up: the neutral birth month/year screen. The sign-up page calls
// this BEFORE it asks Supabase to create the account. Anyone under the age limit,
// or sending a missing, invalid or future date, gets a refusal that does not say
// what the limit is, plus an httpOnly cookie that refuses every later try from the
// same browser for a year (so going back and typing another date does not help).
// The limit is max(13, the country's own age, the hub setting minimum_signup_age), the same as the
// Before-User-Created hook. If that setting cannot be read, the check fails
// closed with 500 (no cookie). A request from another site is refused without a
// cookie. Nothing is stored or logged here.
const refuse = (setCookie: boolean) => {
  const res = NextResponse.json({ error: "age_refused" }, { status: 403 });
  if (setCookie) {
    res.cookies.set(AGE_GATE_COOKIE, "1", {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: AGE_GATE_COOKIE_MAX_AGE_S,
    });
  }
  return res;
};

const unavailable = () =>
  NextResponse.json({ error: "Sign-up is not available right now. Please try again later." }, { status: 500 });

export async function POST(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;
  let body: { month?: unknown; year?: unknown } | null = null;
  try {
    body = await request.json();
  } catch {
    // Unreadable body: treated as a missing date.
  }
  const { data, error } = await createServiceRoleClient().rpc("minimum_signup_age");
  // 13, or the visitor's country's own higher age (src/lib/age.ts). Unknown country: 13.
  const country = await countryForIp(clientIp(request)).catch(() => null);
  const result = ageCheckOutcome({
    cookieHeader: request.headers.get("cookie"),
    secFetchSite: request.headers.get("sec-fetch-site"),
    origin: request.headers.get("origin"),
    referer: request.headers.get("referer"),
    host: request.headers.get("host"),
    month: body?.month,
    year: body?.year,
  }, { data, error }, new Date(), country);
  if (result.status === 200) return NextResponse.json({ ok: true });
  if (result.status === 500) return unavailable();
  return refuse(result.setCookie);
}
