import { NextResponse, after } from "next/server";
import { pretranslateItem } from "@/lib/translate/pretranslate";
import { requireBuzzStaff } from "@/lib/buzzora/guard";
import { ensureSystemUser } from "@/lib/buzzora/system-user";
import { cleanFormattedText, cleanText } from "@/lib/buzzora/text";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { rateLimitedShared } from "@/lib/ai/server/rate-limit";
import { cleanHtml, prepareHtml } from "@/lib/html/sanitize";
import { refuseCrossSite } from "@/lib/origin-guard";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export const runtime = "nodejs";

// The Creator or a Watcher posts to the Buzzora Board by hand. The post is
// written as AOEhub (so no staff name shows); who wrote it is kept privately in posted_by.
// Hand-written posts (is_ai = false) are not part of the automatic daily news cap; they keep the hourly limit below.
export async function POST(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;
  const guard = await requireBuzzStaff();
  if (!guard.ok) return guard.response;
  if (await rateLimitedShared(`buzz-post:${guard.userId}`, 20, 60 * 60_000)) return NextResponse.json({ error: "Too many posts this hour." }, { status: 429 });

  const b = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!b) return NextResponse.json({ error: "Bad request." }, { status: 400 });
  const kind = ["news", "law", "regulation"].find((k) => k === b.kind);
  const title = cleanText(b.title, 140), country = cleanText(b.country, 60), summary0 = cleanFormattedText(b.summary, 1600), limits0 = cleanFormattedText(b.limits, 600);
  // The formatting editor (Dec 17, 2026) sends HTML; it is cleaned here and its plain text is used for the checks below.
  const summaryHtml = typeof b.summaryHtml === "string" && b.summaryHtml ? prepareHtml(b.summaryHtml, 1600) : null;
  const limitsHtml = typeof b.limitsHtml === "string" && b.limitsHtml ? prepareHtml(b.limitsHtml, 600) : null;
  const summary = summaryHtml ? summaryHtml.text : summary0, limits = limitsHtml ? limitsHtml.text : limits0;
  const publisher = cleanText(b.sourcePublisher, 80), sourceTitle = cleanText(b.sourceTitle, 200) || title;
  let sourceUrl = "";
  try { const u = new URL(String(b.sourceUrl ?? "")); if (u.protocol === "https:" && !u.username && !u.password) sourceUrl = u.toString(); } catch { /* invalid */ }
  if (!kind || title.length < 8 || country.length < 2 || summary.length < 40 || !sourceUrl || publisher.length < 2) {
    return NextResponse.json({ error: "Please fill in the tab, country, headline, summary, and a source (publisher and an https link)." }, { status: 400 });
  }
  const body = `${summary}${limits ? `\n\nImportant limits:\n${limits}` : ""}\n\nSources: ${publisher}.`;
  const bodyHtml = summaryHtml
    ? cleanHtml(summaryHtml.html + (limitsHtml ? "<p><strong>Important limits:</strong></p>" + limitsHtml.html : limits ? "<p><strong>Important limits:</strong><br>" + esc(limits) + "</p>" : "") + "<p>Sources: " + esc(publisher) + ".</p>")
    : "";
  const db = createServiceRoleClient();
  const { data, error } = await db.from("experience_posts").insert({
    author_id: await ensureSystemUser(), board: "buzzora", buzz_kind: kind, country, title, body, ...(bodyHtml ? { body_html: bodyHtml, body_format: "html" } : {}), is_ai: false, posted_by: guard.userId,
    sources: [{ title: sourceTitle, url: sourceUrl, publisher }],
  }).select("id").single();
  if (error) return NextResponse.json({ error: "Could not save the post." }, { status: 500 });
  after(() =>
    pretranslateItem({
      type: "experience-post",
      id: data.id,
      fields: [
        { field: "title", text: title },
        { field: "body", text: body },
      ],
    }).catch((err) => console.error("Buzzora pretranslation failed:", err instanceof Error ? err.message : err)),
  );
  return NextResponse.json({ id: data.id });
}
