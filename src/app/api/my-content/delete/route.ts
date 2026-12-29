import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { deleteFile, type StorageBackend } from "@/lib/storage/router";
import { deleteFromR2Prefix } from "@/lib/storage/r2";
import { deleteStaged } from "@/lib/storage/staging";
import { refuseCrossSite } from "@/lib/origin-guard";

export const runtime = "nodejs";

// A member deleting their own file post or experience post. The stored
// bytes (files, unpacked games, preview pictures and videos) are removed
// first, so nothing is left behind in storage; only then is the post removed.
// If any stored file cannot be removed, nothing is deleted and the member can try again.
// An item with an open report is NOT erased (AOE-SEC-12): it goes to the trash
// (hidden from everyone, kept for the reviewers as evidence) and the 30-day purge
// removes it and its stored files later. Members cannot delete through the API directly.
export async function POST(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;
  const body = (await request.json().catch(() => ({}))) as { kind?: string; id?: string };
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if ((body.kind !== "file" && body.kind !== "post") || !body.id || !uuid.test(body.id)) {
    return NextResponse.json({ error: "Bad request." }, { status: 400 });
  }
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });

  const table = body.kind === "file" ? "file_posts" : "experience_posts";
  const svc = createServiceRoleClient();
  const reportType = body.kind === "file" ? "file" : "experience-post";
  // Read the post and its open reports together instead of one after another.
  const [{ data: target }, { count: openReports }] = await Promise.all([
    svc.from(table).select("id, author_id, deleted_at").eq("id", body.id).maybeSingle(),
    svc
      .from("reports")
      .select("id", { count: "exact", head: true })
      .eq("target_type", reportType)
      .eq("target_id", body.id)
      .eq("status", "open"),
  ]);
  if (!target || target.deleted_at) {
    return NextResponse.json({ error: "Already deleted.", code: "not-found" }, { status: 404 });
  }
  if (target.author_id !== user.id) {
    return NextResponse.json({ error: "That is not yours." }, { status: 403 });
  }
  if ((openReports ?? 0) > 0) {
    const { error } = await svc
      .from(table)
      .update({ deleted_at: new Date().toISOString(), deleted_by: user.id, deleted_reason: "author-deleted" })
      .eq("id", body.id)
      .eq("author_id", user.id)
      .is("deleted_at", null);
    if (error) {
      console.error("Could not move a reported post to the trash:", error.message);
      return NextResponse.json({ error: "Could not delete it. Please try again." }, { status: 500 });
    }
    await svc.from("kb_documents").delete().eq("source_type", body.kind === "file" ? "file-post" : "experience-post").eq("source_id", body.id);
    return NextResponse.json({ ok: true });
  }

  try {
    // The stored files and the preview pictures/videos are listed together.
    const [{ data: assets }, { data: media }] = await Promise.all([
      body.kind === "file"
        ? svc.from("file_assets").select("storage_backend, storage_path, staging_key, game_prefix").eq("file_post_id", body.id)
        : Promise.resolve({ data: [] as unknown[] }),
      svc.from("post_media").select("storage_backend, storage_path, staging_key").eq("owner_type", body.kind === "file" ? "file" : "experience").eq("owner_id", body.id),
    ]);
    if (body.kind === "file") {
      // Remove the stored copies side by side instead of one after another.
      await Promise.all(((assets ?? []) as { storage_backend: StorageBackend | null; storage_path: string | null; staging_key: string | null; game_prefix: string | null }[]).map(async (a) => {
        await Promise.all([
          a.storage_backend && a.storage_path ? deleteFile(a.storage_backend, a.storage_path) : null,
          a.staging_key ? deleteStaged(a.staging_key) : null,
          a.game_prefix ? deleteFromR2Prefix(a.game_prefix) : null,
        ]);
      }));
    }
    await Promise.all(((media ?? []) as { storage_backend: StorageBackend; storage_path: string | null; staging_key: string | null }[]).map(async (m) => {
      await Promise.all([
        m.storage_path ? deleteFile(m.storage_backend, m.storage_path) : null,
        m.staging_key ? deleteStaged(m.staging_key) : null,
      ]);
    }));
  } catch (err) {
    console.error("Could not remove stored files of a deleted post:", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Could not remove the stored files. Nothing was deleted; please try again." }, { status: 500 });
  }

  // The files are gone, so the post must go too: try again if the connection to the database drops.
  let lastError: { message: string } | null = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    const { error } = await svc.from(table).delete().eq("id", body.id).eq("author_id", user.id);
    if (!error) return NextResponse.json({ ok: true });
    lastError = error;
    if (!/fetch failed|ECONNRESET|timeout|network/i.test(error.message)) break;
    await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
  }

  // If the connection dropped after Postgres already committed the delete, do not report a false failure.
  const { data: stillThere } = await svc.from(table).select("id").eq("id", body.id).maybeSingle();
  if (!stillThere) {
    return NextResponse.json({ ok: true });
  }

  console.error("Could not delete a post after removing its files:", lastError?.message);
  return NextResponse.json({ error: "Could not delete it. Please try again." }, { status: 500 });
}
