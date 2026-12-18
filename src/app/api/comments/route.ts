import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { rateLimitedShared } from "@/lib/ai/server/rate-limit";
import { prepareHtml } from "@/lib/html/sanitize";
import { refuseCrossSite } from "@/lib/origin-guard";

export const runtime = "nodejs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PARENT_TYPES = ["file", "experience-post"] as const;
const COMMENT_TYPES = ["question", "suggestion", "sharing"] as const;

// A member posts a new comment or reply with the formatting editor (Dec 18, 2026).
// Same 2-step pattern as /api/experience/post:
//   1. clean HTML with the hub's allowlist and derive plain text;
//   2. insert the plain-text row with the MEMBER'S OWN session (RLS, can_participate,
//      blocked-links check, and rate limits all apply);
//   3. save body_html + body_format='html' with the server key (members have no write grant on them).
export async function POST(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;
  const b = (await request.json().catch(() => ({}))) as {
    parentType?: unknown;
    parentId?: unknown;
    parentCommentId?: unknown;
    type?: unknown;
    html?: unknown;
  };
  const parentType = typeof b.parentType === "string" && (PARENT_TYPES as readonly string[]).includes(b.parentType) ? b.parentType : null;
  const parentId = typeof b.parentId === "string" && UUID.test(b.parentId) ? b.parentId : null;
  const parentCommentId = b.parentCommentId == null ? null : typeof b.parentCommentId === "string" && UUID.test(b.parentCommentId) ? b.parentCommentId : undefined;
  const type = typeof b.type === "string" && (COMMENT_TYPES as readonly string[]).includes(b.type) ? b.type : null;
  if (!parentType || !parentId || parentCommentId === undefined || !type) {
    return NextResponse.json({ error: "Bad request.", code: "bad-request" }, { status: 400 });
  }
  const prepared = prepareHtml(b.html, 5000);
  if (!prepared) {
    return NextResponse.json({ error: "Please write 1 to 5000 characters.", code: "length" }, { status: 400 });
  }

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  if (await rateLimitedShared("comment-new:" + user.id, 30, 600_000)) {
    return NextResponse.json({ error: "Too many comments. Please wait a bit.", code: "rate-limit" }, { status: 429 });
  }

  const { data: created, error } = await supabase
    .from("comments")
    .insert({
      parent_type: parentType,
      parent_id: parentId,
      ...(parentCommentId ? { parent_comment_id: parentCommentId } : {}),
      author_id: user.id,
      type,
      body: prepared.text,
    })
    .select("id, created_at")
    .single();
  if (error || !created) {
    return NextResponse.json({ error: error?.message ?? "Could not save.", code: error?.code }, { status: 400 });
  }

  const id = created.id as string;
  const svc = createServiceRoleClient();
  const { error: htmlError } = await svc
    .from("comments")
    .update({ body_html: prepared.html, body_format: "html" })
    .eq("id", id)
    .eq("author_id", user.id);
  if (htmlError) {
    if (/blocked|not allowed/i.test(htmlError.message)) {
      // Remove the just-inserted row if a blocked link hid inside an HTML href.
      await svc.from("comments").delete().eq("id", id).eq("author_id", user.id);
      return NextResponse.json({ error: htmlError.message, code: "blocked-link" }, { status: 400 });
    }
    console.error("Saving comment formatting failed:", htmlError.message);
  }
  return NextResponse.json({
    id,
    createdAt: created.created_at as string,
    body: prepared.text,
    bodyHtml: htmlError ? undefined : prepared.html,
  });
}
