import { NextResponse } from "next/server";
import { isCronRequest } from "@/lib/server-secrets";
import { runTranslateQueueBatch } from "@/lib/translate/pretranslate";
import { PRETRANSLATED_LANGUAGES } from "@/lib/translate/pretranslate-config";

export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * 15-minute safety-net cron for the 19 pre-translated languages.
 * Advances building/missing UI strings and pre-translates any content items
 * missing cached rows in content_translations. Paced for free-tier limits.
 */
export async function POST(request: Request) {
  if (!isCronRequest(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const q = new URL(request.url).searchParams;
  const maxItems = Math.min(20, Math.max(0, Number(q.get("maxItems") ?? 3) || 0));
  const maxUiChunks = Math.min(10, Math.max(0, Number(q.get("maxUiChunks") ?? 3) || 0));
  const paceMs = Math.min(15_000, Math.max(0, Number(q.get("paceMs") ?? 1500) || 0));
  const langParam = q.get("lang") ?? "";
  const onlyLang = (PRETRANSLATED_LANGUAGES as readonly string[]).includes(langParam) ? langParam : undefined;

  try {
    const summary = await runTranslateQueueBatch({ maxItems, maxUiChunks, paceMs, onlyLang });
    return NextResponse.json({ ok: true, ...summary });
  } catch (err) {
    console.error("translate-queue job failed:", err instanceof Error ? err.message : err);
    return NextResponse.json({ ok: false, error: "Translation queue failed." }, { status: 500 });
  }
}
