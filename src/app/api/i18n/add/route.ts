import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { rateLimitedShared } from "@/lib/ai/server/rate-limit";
import { addLanguage, buildStep } from "@/lib/translate/ui-languages";
import { LANG_PATTERN } from "@/lib/translate/languages";
import { normalizeLangCode } from "@/lib/translate/ui-fill";
import { isStaticLanguage } from "@/lib/i18n/strings";
import { refuseCrossSite } from "@/lib/origin-guard";

export const runtime = "nodejs";

// Step 1: name a language ({ name }). Step 2 and on: keep calling with
// { lang } until the language is ready; each call translates the next block.
export async function POST(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  // Adding or building a language calls the hub AI, so only signed-in members may do it.
  if (!user) {
    return NextResponse.json({ ok: false, error: "Please sign in to add a new language.", code: "sign_in_required" }, { status: 401 });
  }

  let body: { name?: unknown; lang?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  const who = `u:${user.id}`;

  if (typeof body.lang === "string") {
    if (!LANG_PATTERN.test(body.lang) || isStaticLanguage(body.lang) || normalizeLangCode(body.lang) !== body.lang) return NextResponse.json({ error: "Invalid language." }, { status: 400 });
    if (await rateLimitedShared(`i18nbuild:${who}`, 60, 10 * 60_000)) {
      return NextResponse.json({ error: "Please wait a few minutes and try again." }, { status: 429 });
    }
    const step = await buildStep(body.lang);
    return NextResponse.json(step, { status: step.ok ? 200 : 502 });
  }

  const name = typeof body.name === "string" ? body.name : "";
  if (await rateLimitedShared(`i18nadd:${who}`, 5, 60 * 60_000)) {
    return NextResponse.json({ ok: false, error: "You have tried several languages. Please wait a while and try again." }, { status: 429 });
  }
  const result = await addLanguage(name);
  return NextResponse.json(result, { status: result.ok ? 200 : 400 });
}
