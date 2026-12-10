import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { refuseCrossSite } from "@/lib/origin-guard";
import { rateLimitedShared } from "@/lib/ai/server/rate-limit";
import { cleanDigestCountry } from "@/lib/digest/config";

export const runtime = "nodejs";

// A signed-in member's choice about the weekly best-posts email: { opt_in: boolean, country: "CA" | null }.
// Used by the policy-update (re-consent) page. (At sign-up the same two answers travel with the sign-up
// form and are recorded by the database itself.) The write goes through a server-only database function,
// which refuses to switch the email on when a parent or guardian switched it off (409 "parent_off").
// The country is only this email's own pick from a short list: it is never taken from the IP address.
export async function POST(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;
  const body = (await request.json().catch(() => ({}))) as { opt_in?: unknown; country?: unknown };
  if (typeof body.opt_in !== "boolean") return NextResponse.json({ error: "Bad request." }, { status: 400 });
  const country = body.country == null || body.country === "" ? null : cleanDigestCountry(body.country);
  if (body.country != null && body.country !== "" && !country) return NextResponse.json({ error: "Bad request." }, { status: 400 });

  const { data: { user } } = await (await createClient()).auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  if (await rateLimitedShared(`digest-prefs:${user.id}`, 20, 10 * 60_000)) {
    return NextResponse.json({ error: "Please try again in a little while." }, { status: 429 });
  }
  const { error } = await createServiceRoleClient().rpc("set_digest_prefs", { p_user: user.id, p_opt_in: body.opt_in, p_country: country });
  if (error) {
    if (error.code === "42501") return NextResponse.json({ error: "parent_off" }, { status: 409 });
    console.error("digest preferences failed:", error.message);
    return NextResponse.json({ error: "Could not save. Please try again." }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
