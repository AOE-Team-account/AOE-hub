import { cleanLicence } from "@/lib/files/licences";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { rateLimitedShared } from "@/lib/ai/server/rate-limit";
import { cleanCustomKind, validCustomKind } from "@/lib/posts/custom-kind";
import { prepareHtmlDetailed } from "@/lib/html/sanitize";
import { refuseCrossSite } from "@/lib/origin-guard";
import { invalidateTranslations } from "@/lib/translate/invalidate";

const POST_KINDS = ["question", "starting-out", "milestones", "struggles", "curriculum-reviews", "philosophy", "reflections", "just-sharing", "custom"];

export const runtime = "nodejs";

// A member updating the text of their OWN post (body) or file (title and
// description). Members cannot write to those tables directly, so this route
// checks ownership with the member's own session and then saves with the server
// key. The blocked-links check in the database still runs on the new text. The
// item is checked again by the daily automatic check (its auto_checks row is
// cleared), and old machine translations stop being used because their source
// text changed. Formatting marks are kept as typed: they are drawn safely
// (never as HTML) by RichText.
// Since Dec 17, 2026 the editor sends HTML (field html): it is cleaned with the hub's allowlist,
// saved in body_html / description_html (format 'html'), and its plain text fills body /
// description, which translation, search, previews and the checks keep using.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;
  const b = (await request.json().catch(() => ({}))) as {
    kind?: unknown; id?: unknown; title?: unknown; text?: unknown; body?: unknown; description?: unknown;
    licence?: unknown; category?: unknown; customKind?: unknown; html?: unknown; bodyHtml?: unknown; descriptionHtml?: unknown;
  };
  const kind = b.kind === "file" ? "file" : b.kind === "post" ? "post" : null;
  const id = typeof b.id === "string" && UUID.test(b.id) ? b.id : null;
  if (!kind || !id) return NextResponse.json({ error: "Bad request." }, { status: 400 });

  const max = kind === "file" ? 10000 : 20000;
  const rawHtml = b.html ?? (kind === "file" ? b.descriptionHtml : b.bodyHtml);
  const rawText = b.text ?? (kind === "file" ? b.description : b.body);
  let prepared: { html: string; text: string } | null = null;
  if (rawHtml !== undefined && rawHtml !== null && rawHtml !== "") {
    const detailed = prepareHtmlDetailed(rawHtml, max);
    if (!detailed.ok) {
      if (detailed.reason === "empty") {
        return NextResponse.json({ error: kind === "file" ? "Description cannot be empty." : "Post text cannot be empty.", code: "length", field: "body", current: 0, max }, { status: 400 });
      }
      if (detailed.reason === "html-too-long") {
        return NextResponse.json(
          { error: `Formatted content is too large (${detailed.current.toLocaleString()} / ${detailed.max.toLocaleString()} HTML characters). Try simplifying heavy formatting.`, code: "length", field: "html", current: detailed.current, max: detailed.max },
          { status: 400 }
        );
      }
      return NextResponse.json(
        { error: `${kind === "file" ? "Description" : "Post"} is too long (${detailed.current.toLocaleString()} / ${detailed.max.toLocaleString()} characters).`, code: "length", field: "body", current: detailed.current, max: detailed.max },
        { status: 400 }
      );
    }
    prepared = { html: detailed.html, text: detailed.text };
  }
  const text = prepared ? prepared.text : typeof rawText === "string" ? rawText.replace(/\r/g, "").replace(/\u0000/g, "").trim() : "";
  const title = typeof b.title === "string" ? b.title.replace(/\s+/g, " ").trim() : "";
  if (kind === "post") {
    if (text.length < 1) return NextResponse.json({ error: "Post text cannot be empty.", code: "length", field: "body", current: 0, max: 20000 }, { status: 400 });
    if (text.length > 20000) return NextResponse.json({ error: `Post is too long (${text.length.toLocaleString()} / 20,000 characters).`, code: "length", field: "body", current: text.length, max: 20000 }, { status: 400 });
  }
  if (kind === "file") {
    if (title.length < 1) return NextResponse.json({ error: "Title cannot be empty.", code: "length", field: "title", current: 0, max: 300 }, { status: 400 });
    if (title.length > 300) return NextResponse.json({ error: `Title is too long (${title.length.toLocaleString()} / 300 characters).`, code: "length", field: "title", current: title.length, max: 300 }, { status: 400 });
    if (text.length > 10000) return NextResponse.json({ error: `Description is too long (${text.length.toLocaleString()} / 10,000 characters).`, code: "length", field: "body", current: text.length, max: 10000 }, { status: 400 });
  }

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  if (await rateLimitedShared(`edit:${user.id}`, 30, 60 * 60_000)) return NextResponse.json({ error: "Too many edits this hour.", code: "slow" }, { status: 429 });

  const table = kind === "file" ? "file_posts" : "experience_posts";
  const { data: own } = await supabase.from(table).select(kind === "post" ? "id, category, board, is_announcement, link_url" : "id").eq("id", id).eq("author_id", user.id).is("deleted_at", null).maybeSingle();
  if (!own) return NextResponse.json({ error: "That is not yours." }, { status: 403 });
  // The kind can change only on an ordinary Experience post (not Buzzora, announcements or video posts).
  const ownPost = own as unknown as { category?: string | null; board?: string | null; is_announcement?: boolean | null; link_url?: string | null };
  let kindPatch: { category?: string; custom_kind?: string | null } = {};
  if (kind === "post" && b.category !== undefined) {
    if (typeof b.category !== "string" || !POST_KINDS.includes(b.category)) return NextResponse.json({ error: "Unknown kind.", code: "kind" }, { status: 400 });
    if (ownPost.board === "buzzora" || ownPost.is_announcement || ownPost.link_url || ownPost.category === "videos") return NextResponse.json({ error: "This post keeps its kind.", code: "kind" }, { status: 400 });
    if (b.category === "custom" && !validCustomKind(b.customKind)) return NextResponse.json({ error: "Bad custom kind.", code: "kind" }, { status: 400 });
    kindPatch = { category: b.category, custom_kind: b.category === "custom" ? cleanCustomKind(b.customKind) : null };
  }
  // Same rule as writing a new post: active, not restricted (migration 42).
  const { data: canWrite } = await supabase.rpc("my_can_participate");
  if (canWrite !== true) return NextResponse.json({ error: "Your account cannot edit right now." }, { status: 403 });

  const svc = createServiceRoleClient();
  const licence = kind === "file" && b.licence !== undefined ? cleanLicence(b.licence) : null;
  if (kind === "file" && b.licence !== undefined && !licence) return NextResponse.json({ error: "Unknown licence." }, { status: 400 });
  const fileHtml = prepared ? { description_html: prepared.html, description_format: "html" } : { description_html: null, description_format: "markdown" };
  const postHtml = prepared ? { body_html: prepared.html, body_format: "html" } : { body_html: null, body_format: "markdown" };
  const postTitle = kind === "post" && typeof b.title === "string" ? b.title.trim() : undefined;
  if (postTitle !== undefined && postTitle.length > 300) return NextResponse.json({ error: "Title must be 300 characters or fewer." }, { status: 400 });
  const patch = kind === "file" ? { title, description: text, updated_at: new Date().toISOString(), ...fileHtml, ...(licence ? { licence } : {}) } : { ...(postTitle !== undefined ? { title: postTitle || null } : {}), body: text, ...postHtml, ...kindPatch };
  const { error } = await svc.from(table).update(patch).eq("id", id).eq("author_id", user.id).is("deleted_at", null);
  if (error) {
    const blocked = /blocked|not allowed/i.test(error.message);
    if (!blocked) console.error("Edit failed:", error.message);
    return NextResponse.json({ error: "Could not save.", code: blocked ? "blocked-link" : "failed" }, { status: blocked ? 400 : 500 });
  }
  // Check the new text again in the next daily automatic check.
  await svc.from("auto_checks").delete().eq("item_type", kind === "file" ? "file" : "experience-post").eq("item_id", id);
  // Forget saved translations of the old text, so every language is translated again from the new text.
  await invalidateTranslations(svc, kind === "file" ? "file" : "experience-post", id);
  return NextResponse.json({ ok: true });
}
