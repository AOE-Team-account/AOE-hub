import { NextResponse } from "next/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { banHash, banHashMethod, verifyStandardWebhook } from "@/lib/moderation/ban-hash";
import { countryForIp, signupRegionStatus } from "@/lib/geo/country";
import { effectiveMinSignupAge, passesAgeFromMetadata } from "@/lib/age";
import { EMAIL_BLOCKED_CODE } from "@/lib/blocked-emails";

export const runtime = "nodejs";

// Policy item 2: Supabase Auth calls this before it creates an account (the
// "Before User Created" HTTP hook, switched on in the Supabase dashboard under
// Authentication > Hooks, with this URL). It refuses the sign-up when the keyed
// hash of the email is on the banned list (an account closed for repeated
// copyright infringement whose ban has not ended). Only Supabase can call it: the
// request must carry a valid signature made with BEFORE_USER_CREATED_HOOK_SECRET.
// Age screen: it also refuses a sign-up unless user metadata carries a valid birth
// month and year (birth_month, birth_year) that reach the minimum age (src/lib/age.ts,
// raised by the hub setting minimum_signup_age if that is higher). A missing,
// invalid or future date is refused, and the message never says the limit. It
// refuses a sign-up unless accepted_terms is the boolean true or the exact
// string "true" (AOE-SIGNUP-01). The database checks the same again when the
// account is created. Accounts the hub's own server creates skip both checks.
// Nothing about the person is stored or logged here.
export async function POST(request: Request) {
  const body = await request.text();
  if (!verifyStandardWebhook(body, request.headers, process.env.BEFORE_USER_CREATED_HOOK_SECRET)) {
    return NextResponse.json({ error: { http_code: 401, message: "Invalid signature." } }, { status: 401 });
  }
  let email = "";
  let meta: Record<string, unknown> | undefined;
  let termsAccepted = false;
  let serverCreated = false;
  let ipAddress: string | null = null;
  try {
    type Meta = Record<string, unknown> | undefined;
    const event = JSON.parse(body) as {
      metadata?: { ip_address?: unknown };
      user?: { email?: unknown; user_metadata?: Meta; app_metadata?: Meta };
    };
    email = typeof event.user?.email === "string" ? event.user.email : "";
    meta = event.user?.user_metadata;
    const rawTerms = event.user?.user_metadata?.accepted_terms;
    termsAccepted = rawTerms === true || rawTerms === "true";
    serverCreated = event.user?.app_metadata?.aoe_created_by_server === true;
    // Supabase sends the request address on the hook payload as metadata.ip_address,
    // not in user_metadata or app_metadata (those could be set by the client).
    const hookIp = event.metadata?.ip_address;
    ipAddress = typeof hookIp === "string" ? hookIp : null;
  } catch {
    return NextResponse.json({ error: { http_code: 400, message: "Bad request." } }, { status: 400 });
  }

  const svc = createServiceRoleClient();
  if (!serverCreated) {
    const { data: minAge, error: minAgeError } = await svc.rpc("minimum_signup_age");
    // 13, or the country's own higher age (src/lib/age.ts); unknown country: 13.
    const country = await countryForIp(ipAddress).catch(() => null);
    const min = minAgeError ? null : effectiveMinSignupAge(minAge, country);
    if (min === null) {
      console.error("before-user-created: minimum-signup-age lookup failed:", minAgeError?.message ?? "unexpected answer");
      return NextResponse.json({ error: { http_code: 500, message: "Sign-up is not available right now. Please try again later." } }, { status: 500 });
    }
    if (!passesAgeFromMetadata(meta, min)) {
      return NextResponse.json({ error: { http_code: 403, message: "age_refused" } }, { status: 403 });
    }
    if (!termsAccepted) {
      return NextResponse.json({ error: { http_code: 400, message: "terms_not_accepted" } }, { status: 400 });
    }
  }
  if (!email) return NextResponse.json({});

  // The Creator's email block list (public.blocked_emails). Applies to every sign-up,
  // including server-created ones. Fail-closed: if the list cannot be read, refuse (500).
  {
    const { data: isBlocked, error: blockError } = await svc.rpc("is_email_blocked", { p_email: email });
    if (blockError) {
      console.error("before-user-created: email block-list lookup failed:", blockError.message);
      return NextResponse.json({ error: { http_code: 500, message: "Sign-up is not available right now. Please try again later." } }, { status: 500 });
    }
    if (isBlocked === true) {
      return NextResponse.json({ error: { http_code: 403, message: EMAIL_BLOCKED_CODE } }, { status: 403 });
    }
  }

  // Block sign-ups from blocked regions (server-created accounts skip this step).
  // Fail-closed: the sign-up is refused in both cases below (the sign-up page then
  // opens /blocked). region_blocked means the file placed the address in a blocked
  // country. region_unknown means we cannot tell (missing file, lookup error, or a
  // missing, unknown, private, loopback or reserved address) so the page must not
  // say the visitor appears to be in a blocked country. Neither code puts the
  // address or country in the URL. An empty list of blocked countries blocks
  // everyone as region_unknown. If the list itself cannot be read (database error),
  // the sign-up is refused as "not available" (500).
  if (!serverCreated) {
    try {
      const { data: blocked, error: blockedError } = await svc.rpc("signup_blocked_countries");
      if (blockedError || !Array.isArray(blocked)) {
        console.error("before-user-created: blocked-countries lookup failed:", blockedError?.message ?? "unexpected answer");
        return NextResponse.json({ error: { http_code: 500, message: "Sign-up is not available right now. Please try again later." } }, { status: 500 });
      }
      // An empty list is not "check off": signupRegionStatus answers "unknown" for it,
      // so everyone gets region_unknown (fail closed).
      const status = await signupRegionStatus(ipAddress, blocked as string[]);
      if (status === "blocked") {
        return NextResponse.json({ error: { http_code: 403, message: "region_blocked" } }, { status: 403 });
      }
      if (status === "unknown") {
        return NextResponse.json({ error: { http_code: 403, message: "region_unknown" } }, { status: 403 });
      }
    } catch {
      return NextResponse.json({ error: { http_code: 403, message: "region_unknown" } }, { status: 403 });
    }
  }

  const method = await banHashMethod(svc);
  const hash = method ? banHash(email, method) : null;
  if (!hash) {
    // No secret or no method: no ban could have been stored with them, so let the
    // sign-up through rather than block everyone (and say so in the server log).
    console.error("before-user-created: BAN_HASH_SECRET or ban_email_hash_method is not set; sign-up not checked.");
    return NextResponse.json({});
  }
  const { data, error } = await svc.rpc("is_email_banned", { p_email_hash: hash, p_hash_method: method });
  if (error) {
    console.error("before-user-created: ban check failed:", error.message);
    return NextResponse.json({ error: { http_code: 500, message: "Sign-up is not available right now. Please try again later." } }, { status: 500 });
  }
  if (data === true) {
    return NextResponse.json({ error: { http_code: 403, message: "This email address cannot be used to create an account." } }, { status: 403 });
  }
  return NextResponse.json({});
}
