import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { rateLimitedShared } from "@/lib/ai/server/rate-limit";
import { clientIp } from "@/lib/client-ip";
import { languageIsAvailable } from "@/lib/translate/languages";
import { parseRequests, translateItems } from "@/lib/translate/content";
import { refuseCrossSite } from "@/lib/origin-guard";

export const runtime = "nodejs";

// Translates what members wrote, on request of the page showing it:
// POST { lang, items: [{ type, id, field }] }. The text is read from the
// database through the caller's own session (so only what they may see).
export async function POST(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  // Signed-out visitors used to be refused (401), so they always saw the original text. They now get the
  // translations that are already saved, and never start a new AI translation.

  let body: { lang?: unknown; items?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  const lang = typeof body.lang === "string" ? body.lang : "";
  const available = await languageIsAvailable(lang);
  if (!available.ok) return NextResponse.json({ error: "Unknown language." }, { status: 400 });

  const items = parseRequests(body.items);
  if (items.length === 0) return NextResponse.json({ results: {} });

  // Translations have their own rate limit (AOE-SEC-04).
  const limited = user
    ? await rateLimitedShared(`tr:u:${user.id}`, 60, 60_000)
    : await rateLimitedShared(`tr:ip:${clientIp(request) ?? "none"}`, 60, 60_000);
  if (limited) return NextResponse.json({ error: "Too many requests." }, { status: 429 });

  const results = await translateItems(supabase, items, lang, available.englishName, { cacheOnly: !user });
  return NextResponse.json({ results });
}
