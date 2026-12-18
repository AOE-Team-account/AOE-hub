import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { rateLimitedShared } from "@/lib/ai/server/rate-limit";
import { getRequestLanguage } from "@/lib/i18n/server";
import { refuseCrossSite } from "@/lib/origin-guard";

export const runtime = "nodejs";

// Policy item 1: a signed-in member agrees again to the Terms of Use and
// the Copyright and Takedown Policy after a material change ("We updated our
// Terms", /policies-update). One record per agreement, written only by the
// database function record_consent (server only), which checks that these are
// the current versions and ignores a repeat. Stored: account, both versions,
// time, method and screen language. Never the IP address.
// Sign-up is recorded by the database itself when the account is created.
const LANG = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
const VERSION = /^[A-Za-z0-9._-]{1,64}$/;

export async function POST(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;
  const body = (await request.json().catch(() => ({}))) as { terms_version?: unknown; copyright_version?: unknown; ui_language?: unknown };
  const termsVersion = typeof body.terms_version === "string" ? body.terms_version : "";
  const copyrightVersion = typeof body.copyright_version === "string" ? body.copyright_version : "";
  if (!VERSION.test(termsVersion) || !VERSION.test(copyrightVersion)) {
    return NextResponse.json({ error: "Bad request." }, { status: 400 });
  }

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  if (await rateLimitedShared(`consent:${user.id}`, 10, 10 * 60_000)) {
    return NextResponse.json({ error: "Please try again in a little while." }, { status: 429 });
  }

  // The language the page was shown in (sent by the page), else this request's language.
  const sent = typeof body.ui_language === "string" && body.ui_language.length <= 35 && LANG.test(body.ui_language) ? body.ui_language : null;
  const uiLanguage = sent ?? (await getRequestLanguage()).lang;

  const { error } = await createServiceRoleClient().rpc("record_consent", {
    p_user: user.id,
    p_terms_version: termsVersion,
    p_copyright_version: copyrightVersion,
    p_method: "reconsent_after_change",
    p_ui_language: uiLanguage,
  });
  if (error) {
    // 22023: not the current versions (a newer one was published meanwhile).
    if (error.code === "22023") return NextResponse.json({ error: "stale" }, { status: 409 });
    if (error.code === "42501") return NextResponse.json({ error: "This account cannot agree right now." }, { status: 403 });
    console.error("consent: could not record the agreement:", error.message);
    return NextResponse.json({ error: "Could not save. Please try again." }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
