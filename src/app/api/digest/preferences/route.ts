import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { refuseCrossSite } from "@/lib/origin-guard";
import { rateLimitedShared } from "@/lib/ai/server/rate-limit";
import { cleanDigestCountries } from "@/lib/digest/config";

export const runtime = "nodejs";

// A signed-in member's own choice about the weekly best-posts email:
//   { opt_in?: boolean, countries?: string[], notice_seen?: true }
// opt_in and countries are saved together when opt_in is sent (countries: the ones chosen; none = []).
// notice_seen: true records that the member saw the weekly email notice on /policies-update.
// Written through a server-only database function. Switching it on also clears a parent or guardian "off" (DG-2).
// The countries are only this email's own picks from a short list: never taken from the IP address.
export async function POST(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;
  const body = (await request.json().catch(() => ({}))) as { opt_in?: unknown; countries?: unknown; notice_seen?: unknown };
  const hasChoice = body.opt_in !== undefined;
  if (hasChoice && typeof body.opt_in !== "boolean") return NextResponse.json({ error: "Bad request." }, { status: 400 });
  const countries = body.countries === undefined || body.countries === null ? [] : cleanDigestCountries(body.countries);
  if (!countries) return NextResponse.json({ error: "Bad request." }, { status: 400 });
  const noticeSeen = body.notice_seen === true;
  if (!hasChoice && !noticeSeen) return NextResponse.json({ error: "Bad request." }, { status: 400 });

  const { data: { user } } = await (await createClient()).auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  if (await rateLimitedShared(`digest-prefs:${user.id}`, 20, 10 * 60_000)) {
    return NextResponse.json({ error: "Please try again in a little while." }, { status: 429 });
  }
  const db = createServiceRoleClient();
  if (hasChoice) {
    const { error } = await db.rpc("set_digest_prefs", { p_user: user.id, p_opt_in: body.opt_in, p_countries: countries, p_notice_seen: noticeSeen });
    if (error) {
      console.error("digest preferences failed:", error.message);
      return NextResponse.json({ error: "Could not save. Please try again." }, { status: 500 });
    }
  } else {
    const { error } = await db.from("profiles").update({ digest_notice_seen_at: new Date().toISOString() }).eq("id", user.id).is("digest_notice_seen_at", null);
    if (error) return NextResponse.json({ error: "Could not save. Please try again." }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}

// The signed-in member's own saved choice (Settings and the policy-update page start from it).
export async function GET(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;
  const { data: { user } } = await (await createClient()).auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  const { data, error } = await createServiceRoleClient()
    .from("profiles").select("digest_opt_in, digest_countries, digest_parent_off, digest_parent_off_at, digest_notice_seen_at").eq("id", user.id).maybeSingle();
  if (error) return NextResponse.json({ error: "Could not load." }, { status: 500 });
  const row = (data ?? {}) as { digest_opt_in?: boolean; digest_countries?: string[] | null; digest_notice_seen_at?: string | null; digest_parent_off?: boolean; digest_parent_off_at?: string | null };
  const parentOff = row.digest_parent_off === true && row.digest_opt_in !== true;
  return NextResponse.json(
    { opt_in: row.digest_opt_in === true, countries: cleanDigestCountries(row.digest_countries) ?? [], notice_seen: !!row.digest_notice_seen_at, parent_off_at: parentOff ? row.digest_parent_off_at ?? null : null },
    { headers: { "cache-control": "no-store" } },
  );
}
