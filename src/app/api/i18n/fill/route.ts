import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { rateLimitedShared } from "@/lib/ai/server/rate-limit";
import { fillMissing } from "@/lib/translate/ui-languages";
import { LANG_PATTERN } from "@/lib/translate/languages";
import { normalizeLangCode } from "@/lib/translate/ui-fill";
import { isStaticLanguage } from "@/lib/i18n/strings";
import { refuseCrossSite } from "@/lib/origin-guard";

export const runtime = "nodejs";

// Mends an AI-added language that is already ready: POST { lang } translates the
// next block of interface strings it is missing (new ones added to the hub
// later, or ones that failed before) and says how many are left to try.
// Only signed-in members may call it (it uses the hub AI), it has its own rate
// limits and daily allowance, and a failure never affects the page: the reader
// simply keeps seeing English for those strings. Called quietly by the page.
export async function POST(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ ok: false, error: "Please sign in.", code: "sign_in_required" }, { status: 401 });
  }

  let body: { lang?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid request." }, { status: 400 });
  }
  const lang = typeof body.lang === "string" ? body.lang : "";
  // Only the one canonical spelling is accepted (zh-cn, ZH-CN, zh-Hant... are never AI languages).
  if (!LANG_PATTERN.test(lang) || isStaticLanguage(lang) || normalizeLangCode(lang) !== lang) {
    return NextResponse.json({ ok: false, error: "Invalid language." }, { status: 400 });
  }

  // One member: a few blocks a minute at most. One language: calls from many
  // members at once must not all translate the same block.
  if (await rateLimitedShared(`i18nfill:u:${user.id}`, 30, 10 * 60_000) || await rateLimitedShared(`i18nfill:l:${lang}`, 6, 60_000)) {
    return NextResponse.json({ ok: false, error: "Please wait a little and try again." }, { status: 429 });
  }

  try {
    const result = await fillMissing(lang);
    // Detailed diagnostics are for the protected cron endpoint and server logs.
    const publicResult = result.ok
      ? { ok: true, filled: result.filled, remaining: result.remaining, ...(result.paused !== undefined ? { paused: result.paused } : {}) }
      : { ok: false, error: result.error };
    return NextResponse.json(publicResult, { status: result.ok ? 200 : 502 });
  } catch {
    return NextResponse.json({ ok: false, error: "Could not fill in the translation. It will try again later." }, { status: 500 });
  }
}
