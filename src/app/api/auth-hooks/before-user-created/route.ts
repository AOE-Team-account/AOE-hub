import { NextResponse } from "next/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { banHash, banHashMethod, verifyStandardWebhook } from "@/lib/moderation/ban-hash";

export const runtime = "nodejs";

// Policy item 2: Supabase Auth calls this before it creates an account (the
// "Before User Created" HTTP hook, switched on in the Supabase dashboard under
// Authentication > Hooks, with this URL). It refuses the sign-up when the keyed
// hash of the email is on the banned list (an account closed for repeated
// copyright infringement whose ban has not ended). Only Supabase can call it: the
// request must carry a valid signature made with BEFORE_USER_CREATED_HOOK_SECRET.
// Policy item 5: it also refuses a sign-up without the form's age confirmation at
// or above the hub's minimum age (18 by default), with a plain message. The
// database checks the same again when the account is created.
// Nothing about the person is stored or logged here.
export async function POST(request: Request) {
  const body = await request.text();
  if (!verifyStandardWebhook(body, request.headers, process.env.BEFORE_USER_CREATED_HOOK_SECRET)) {
    return NextResponse.json({ error: { http_code: 401, message: "Invalid signature." } }, { status: 401 });
  }
  let email = "";
  let attested: number | null = null;
  let serverCreated = false;
  try {
    type Meta = Record<string, unknown> | undefined;
    const event = JSON.parse(body) as { user?: { email?: unknown; user_metadata?: Meta; app_metadata?: Meta } };
    email = typeof event.user?.email === "string" ? event.user.email : "";
    const raw = event.user?.user_metadata?.age_attested_min;
    attested = typeof raw === "number" ? raw : typeof raw === "string" && /^[0-9]{1,3}$/.test(raw) ? Number(raw) : null;
    serverCreated = event.user?.app_metadata?.aoe_created_by_server === true;
  } catch {
    return NextResponse.json({ error: { http_code: 400, message: "Bad request." } }, { status: 400 });
  }

  const svc = createServiceRoleClient();
  if (!serverCreated) {
    const { data: minAge } = await svc.rpc("minimum_signup_age");
    const min = typeof minAge === "number" && minAge >= 18 ? minAge : 18;
    if (attested === null || attested < min) {
      return NextResponse.json({ error: { http_code: 403, message: `Accounts are only for people aged ${min} or older.` } }, { status: 403 });
    }
  }
  if (!email) return NextResponse.json({});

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
