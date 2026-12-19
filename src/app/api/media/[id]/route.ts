import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { getR2MediaUrl } from "@/lib/storage/r2";
import { deleteFile } from "@/lib/storage/router";
import { deleteStaged } from "@/lib/storage/staging";
import { cleanPlacement } from "@/lib/media";
import { refuseCrossSite } from "@/lib/origin-guard";

export const runtime = "nodejs";

const UUID_RE = /^[0-9a-f-]{36}$/i;

async function userOwnsMedia(userId: string, ownerType: string, ownerId: string): Promise<boolean> {
  const svc = createServiceRoleClient();
  if (ownerType === "file") {
    const { data } = await svc.from("file_posts").select("author_id").eq("id", ownerId).maybeSingle();
    return Boolean(data && data.author_id === userId);
  }
  if (ownerType === "experience") {
    const { data } = await svc.from("experience_posts").select("author_id, posted_by").eq("id", ownerId).maybeSingle();
    return Boolean(data && (data.author_id === userId || data.posted_by === userId));
  }
  return false;
}

// Serves a preview picture or video by sending the browser to a short-lived
// storage link. Visibility is decided by the database: only previews that
// passed the check (and whose post may be seen) are returned.
export async function GET(_request: Request, { params }: RouteContext<"/api/media/[id]">) {
  const { id } = await params;
  if (!UUID_RE.test(id)) return NextResponse.json({ error: "Not found." }, { status: 404 });
  const supabase = await createClient();
  const { data: row } = await supabase.from("post_media").select("storage_path, storage_backend, scan_status").eq("id", id).maybeSingle();
  if (!row || row.scan_status !== "clean" || !row.storage_path || row.storage_backend !== "r2") {
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  }
  const url = await getR2MediaUrl(row.storage_path as string);
  return NextResponse.redirect(url, { headers: { "cache-control": "private, max-age=600" } });
}

// Author updates an image's text-wrap placement ('center' | 'left' | 'right').
export async function PATCH(request: Request, { params }: RouteContext<"/api/media/[id]">) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;
  const { id } = await params;
  if (!UUID_RE.test(id)) return NextResponse.json({ error: "Not found." }, { status: 404 });
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });

  const body = (await request.json().catch(() => ({}))) as { placement?: unknown };
  const placement = cleanPlacement(body.placement);

  const svc = createServiceRoleClient();
  const { data: row } = await svc.from("post_media").select("id, owner_type, owner_id, kind").eq("id", id).maybeSingle();
  if (!row) return NextResponse.json({ error: "Not found." }, { status: 404 });
  if (!(await userOwnsMedia(user.id, row.owner_type as string, row.owner_id as string))) {
    return NextResponse.json({ error: "Not yours." }, { status: 403 });
  }
  const { error } = await svc.from("post_media").update({ placement }).eq("id", id);
  if (error) return NextResponse.json({ error: "Could not update placement." }, { status: 500 });
  return NextResponse.json({ ok: true, id, placement });
}

// Author removes a preview picture from their own post/file.
export async function DELETE(request: Request, { params }: RouteContext<"/api/media/[id]">) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;
  const { id } = await params;
  if (!UUID_RE.test(id)) return NextResponse.json({ error: "Not found." }, { status: 404 });
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });

  const svc = createServiceRoleClient();
  const { data: row } = await svc.from("post_media").select("id, owner_type, owner_id, storage_path, staging_key").eq("id", id).maybeSingle();
  if (!row) return NextResponse.json({ error: "Not found." }, { status: 404 });
  if (!(await userOwnsMedia(user.id, row.owner_type as string, row.owner_id as string))) {
    return NextResponse.json({ error: "Not yours." }, { status: 403 });
  }
  const { error } = await svc.from("post_media").delete().eq("id", id);
  if (error) return NextResponse.json({ error: "Could not remove preview." }, { status: 500 });
  if (row.storage_path) await deleteFile("r2", row.storage_path as string).catch(() => undefined);
  if (row.staging_key) await deleteStaged(row.staging_key as string).catch(() => undefined);
  return NextResponse.json({ ok: true, id });
}
