import { NextResponse } from "next/server";
import { AGE_GATE_COOKIE, AGE_GATE_COOKIE_MAX_AGE_S, ageCheckDecision } from "@/lib/age";

export const runtime = "nodejs";

// Step 1 of sign-up: the neutral birth month/year screen. The sign-up page calls
// this BEFORE it asks Supabase to create the account. Anyone under the age limit,
// or sending a missing, invalid or future date, gets a refusal that does not say
// what the limit is, plus an httpOnly cookie that refuses every later try from the
// same browser for a year (so going back and typing another date does not help).
// Nothing is stored or logged here. The Supabase Before-User-Created hook checks
// the same date again (src/app/api/auth-hooks/before-user-created).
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

export async function POST(request: Request) {
  let body: { month?: unknown; year?: unknown } | null = null;
  try {
    body = await request.json();
  } catch {
    // Unreadable body: treated as a missing date.
  }
  const { ok, setCookie } = ageCheckDecision({
    cookieHeader: request.headers.get("cookie"),
    secFetchSite: request.headers.get("sec-fetch-site"),
    month: body?.month,
    year: body?.year,
  });
  return ok ? NextResponse.json({ ok: true }) : refuse(setCookie);
}
