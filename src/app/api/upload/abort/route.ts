import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { deleteStaged } from "@/lib/storage/staging";
import { refuseCrossSite } from "@/lib/origin-guard";

export const runtime = "nodejs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Clean up an incomplete (upload_status = 'uploading') file post when browser upload
 * fails or is dropped, so retrying never leaves duplicate file posts behind.
 */
export async function POST(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });

  const body = (await request.json().catch(() => ({}))) as { postId?: unknown };
  const postId = typeof body.postId === "string" && UUID_RE.test(body.postId) ? body.postId : null;
  if (!postId) return NextResponse.json({ error: "Invalid post id." }, { status: 400 });

  const svc = createServiceRoleClient();
  const { data: post } = await svc
    .from("file_posts")
    .select("id, author_id, upload_status")
    .eq("id", postId)
    .maybeSingle();

  if (!post || post.author_id !== user.id) {
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  }
  // Only remove pending draft posts; never touch a published ('ready') post.
  if (post.upload_status !== "uploading") {
    return NextResponse.json({ ok: true, skipped: true });
  }

  const { data: assets } = await svc
    .from("file_assets")
    .select("id, staging_key")
    .eq("file_post_id", postId);

  for (const a of (assets ?? []) as { id: string; staging_key: string | null }[]) {
    if (a.staging_key) {
      await deleteStaged(a.staging_key).catch(() => undefined);
    }
  }

  await svc.from("file_assets").delete().eq("file_post_id", postId);
  await svc.from("file_posts").delete().eq("id", postId).eq("author_id", user.id).eq("upload_status", "uploading");

  return NextResponse.json({ ok: true, deleted: true });
}
