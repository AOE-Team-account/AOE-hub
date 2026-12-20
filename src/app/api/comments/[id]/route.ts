import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { rateLimitedShared } from "@/lib/ai/server/rate-limit";
import { prepareHtml } from "@/lib/html/sanitize";
import { refuseCrossSite } from "@/lib/origin-guard";
import { invalidateTranslations } from "@/lib/translate/invalidate";

export const runtime = "nodejs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// A member edits their own comment or reply (Dec 18, 2026).
// Step 1 updates body + updated_at through the member's own session so migration 57's
// RLS policy (author only, active & not restricted) and blocked-links trigger enforce all rules.
// Step 2 writes the sanitized body_html + body_format='html' with the server key and clears
// stale auto_checks so the edited comment is re-checked.
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Unknown comment." }, { status: 400 });

  const b = (await request.json().catch(() => ({}))) as { html?: unknown };
  const prepared = prepareHtml(b.html, 5000);
  if (!prepared) {
    return NextResponse.json({ error: "Please write 1 to 5000 characters.", code: "length" }, { status: 400 });
  }

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  if (await rateLimitedShared("comment-edit:" + user.id, 30, 600_000)) {
    return NextResponse.json({ error: "Too many edits. Please wait a bit.", code: "rate-limit" }, { status: 429 });
  }

  const now = new Date().toISOString();
  const { data: updated, error } = await supabase
    .from("comments")
    .update({ body: prepared.text, updated_at: now })
    .eq("id", id)
    .eq("author_id", user.id)
    .is("deleted_at", null)
    .select("id, updated_at")
    .maybeSingle();

  if (error) {
    const blocked = /blocked|not allowed/i.test(error.message);
    return NextResponse.json({ error: error.message, code: blocked ? "blocked-link" : error.code }, { status: 400 });
  }
  if (!updated) {
    const { data: canWrite } = await supabase.rpc("my_can_participate");
    if (canWrite !== true) {
      return NextResponse.json({ error: "Your account cannot edit right now.", code: "42501" }, { status: 403 });
    }
    return NextResponse.json({ error: "Comment not found or not yours." }, { status: 404 });
  }

  const svc = createServiceRoleClient();
  const { error: htmlError } = await svc
    .from("comments")
    .update({ body_html: prepared.html, body_format: "html" })
    .eq("id", id)
    .eq("author_id", user.id)
    .is("deleted_at", null);
  if (htmlError) {
    const blocked = /blocked|not allowed/i.test(htmlError.message);
    if (blocked) {
      return NextResponse.json({ error: htmlError.message, code: "blocked-link" }, { status: 400 });
    }
    console.error("Updating comment formatting failed:", htmlError.message);
  }
  await svc.from("auto_checks").delete().eq("item_type", "comment").eq("item_id", id);
  // Forget saved translations of the old comment text.
  await invalidateTranslations(svc, "comment", id);

  return NextResponse.json({
    id,
    body: prepared.text,
    bodyHtml: htmlError ? undefined : prepared.html,
    updatedAt: (updated.updated_at as string) || now,
  });
}
