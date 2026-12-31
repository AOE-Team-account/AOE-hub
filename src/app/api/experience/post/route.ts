import { NextResponse, after } from "next/server";
import { pretranslateItem } from "@/lib/translate/pretranslate";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { prepareHtml } from "@/lib/html/sanitize";
import { cleanCustomKind, validCustomKind } from "@/lib/posts/custom-kind";
import { refuseCrossSite } from "@/lib/origin-guard";

export const runtime = "nodejs";

// A member writes a new Experience post with the formatting editor (Dec 17, 2026).
// Before this the browser inserted the row itself. Now:
//   1. the HTML is cleaned here with the hub's allowlist and turned into plain text;
//   2. the row (plain text only) is inserted with the MEMBER'S OWN session, so every rule
//      in the database still applies to them: row-level security, 10 posts a day, question
//      limits, kinds, the blocked-links check;
//   3. the cleaned HTML is added with the server key. Members cannot write the HTML
//      columns themselves (migration 55: no column grant, plus a trigger).
const KINDS = ["question", "starting-out", "milestones", "struggles", "curriculum-reviews", "philosophy", "reflections", "just-sharing", "custom"];

export async function POST(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;
  const b = (await request.json().catch(() => ({}))) as { category?: unknown; customKind?: unknown; title?: unknown; html?: unknown; madeWithAi?: unknown };
  const category = typeof b.category === "string" && KINDS.includes(b.category) ? b.category : null;
  if (!category) return NextResponse.json({ error: "Unknown kind.", code: "kind" }, { status: 400 });
  if (category === "custom" && !validCustomKind(b.customKind)) return NextResponse.json({ error: "Bad custom kind.", code: "kind" }, { status: 400 });
  const rawTitle = typeof b.title === "string" ? b.title.trim() : "";
  if (rawTitle.length > 300) return NextResponse.json({ error: "Title must be 300 characters or fewer.", code: "length" }, { status: 400 });
  const prepared = prepareHtml(b.html, 20000);
  if (!prepared) return NextResponse.json({ error: "Please write 1 to 20000 characters.", code: "length" }, { status: 400 });

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });

  const { data: created, error } = await supabase
    .from("experience_posts")
    .insert({ author_id: user.id, category, ...(rawTitle ? { title: rawTitle } : {}), body: prepared.text, made_with_ai: b.madeWithAi === true, ...(category === "custom" ? { custom_kind: cleanCustomKind(b.customKind) } : {}) })
    .select("id")
    .single();
  // The database message is passed on so the page can pick a friendly message in the reader's language.
  if (error || !created) return NextResponse.json({ error: error?.message ?? "Could not save.", code: error?.code }, { status: 400 });

  const id = created.id as string;
  const svc = createServiceRoleClient();
  const { error: htmlError } = await svc.from("experience_posts").update({ body_html: prepared.html, body_format: "html" }).eq("id", id).eq("author_id", user.id);
  // The post is already saved as plain text (lists and line breaks still show), so it is not lost.
  if (htmlError) console.error("Saving the formatting failed:", htmlError.message);
  const customKind = category === "custom" ? cleanCustomKind(b.customKind) : "";
  after(() =>
    pretranslateItem({
      type: "experience-post",
      id,
      fields: [
        ...(rawTitle ? [{ field: "title", text: rawTitle }] : []),
        { field: "body", text: prepared.text },
        ...(customKind ? [{ field: "custom_kind", text: customKind }] : []),
      ],
    }).catch((err) => console.error("Post pretranslation failed:", err instanceof Error ? err.message : err)),
  );
  return NextResponse.json({ id, formatted: !htmlError });
}
