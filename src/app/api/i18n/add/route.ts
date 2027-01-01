import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { rateLimitedShared } from "@/lib/ai/server/rate-limit";
import { addLanguage, buildStep } from "@/lib/translate/ui-languages";
import { LANG_PATTERN } from "@/lib/translate/languages";
import { normalizeLangCode } from "@/lib/translate/ui-fill";
import { isAddLanguageRateLimited } from "@/lib/translate/add-rate-limit";
import { isStaticLanguage } from "@/lib/i18n/strings";
import { refuseCrossSite } from "@/lib/origin-guard";
import { clientIp, clientNetwork } from "@/lib/client-ip";

export const runtime = "nodejs";

// Step 1: name a language ({ name }). Step 2 and on: keep calling with
// { lang } until the language is ready; each call translates the next block.
// Works for both signed-in members and signed-out visitors, guarded by
// per-account or per-IP rate limits plus site-wide daily (3/day) and total (30) caps.
export async function POST(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;

  let userId: string | null = null;
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    userId = user?.id ?? null;
  } catch {
    userId = null;
  }

  let body: { name?: unknown; lang?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  const ip = userId ? null : clientIp(request);
  const actor = userId ? { userId } : { ip, network: ip ? clientNetwork(ip) : null };

  if (typeof body.lang === "string") {
    if (!LANG_PATTERN.test(body.lang) || isStaticLanguage(body.lang) || normalizeLangCode(body.lang) !== body.lang) {
      return NextResponse.json({ error: "Invalid language." }, { status: 400 });
    }
    if (await isAddLanguageRateLimited(rateLimitedShared, actor, { kind: "build", lang: body.lang })) {
      return NextResponse.json({ error: "Please wait a few minutes and try again." }, { status: 429 });
    }
    const step = await buildStep(body.lang);
    const publicStep = step.ok ? { ok: true, language: step.language } : { ok: false, error: step.error };
    return NextResponse.json(publicStep, { status: step.ok ? 200 : 502 });
  }

  const name = typeof body.name === "string" ? body.name : "";
  if (await isAddLanguageRateLimited(rateLimitedShared, actor, { kind: "add" })) {
    return NextResponse.json({ ok: false, error: "You have tried several languages. Please wait a while and try again." }, { status: 429 });
  }
  const result = await addLanguage(name);
  return NextResponse.json(result, { status: result.ok ? 200 : 400 });
}
