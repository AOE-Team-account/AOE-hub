import { after, NextResponse } from "next/server";
import { getViewerId } from "@/lib/auth/viewer";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { getDownloadUrl } from "@/lib/storage/router";

export async function GET(request: Request, { params }: RouteContext<"/api/download/[assetId]">) {
  const { assetId } = await params;
  const supabase = await createClient();

  // Run token verification, the member's RLS visibility check, and the server-only
  // storage lookup all in parallel to avoid extra sequential round-trips.
  // The server-key read is only used after viewerId and visible both pass.
  const [viewerId, { data: visible }, { data: asset }] = await Promise.all([
    getViewerId(supabase),
    supabase.from("file_assets").select("id, scan_status").eq("id", assetId).maybeSingle(),
    createServiceRoleClient()
      .from("file_assets")
      .select("id, file_post_id, storage_path, storage_backend, scan_status, original_name, label, file_posts(aoe_curriculum)")
      .eq("id", assetId)
      .maybeSingle(),
  ]);
  if (!viewerId) {
    return NextResponse.json({ error: "You must be signed in to download." }, { status: 401 });
  }
  if (!visible || visible.scan_status !== "clean") {
    return NextResponse.json({ error: "This file isn't available for download." }, { status: 404 });
  }

  if (!asset || asset.scan_status !== "clean" || !asset.storage_path || !asset.storage_backend) {
    return NextResponse.json({ error: "This file isn't available for download." }, { status: 404 });
  }

  const postRel = (asset as { file_posts?: { aoe_curriculum?: boolean | null } | { aoe_curriculum?: boolean | null }[] | null }).file_posts;
  const post = Array.isArray(postRel) ? postRel[0] : postRel;
  const url = await getDownloadUrl(asset.storage_backend as string, asset.storage_path, asset.original_name || asset.label, { aoeCurriculum: post?.aoe_curriculum === true });

  // Count the download after the redirect is sent, so counting never holds the download back.
  // The file page reads the number again when it is shown.
  after(async () => {
    try {
      const { error } = await createServiceRoleClient().rpc("record_download", { p_asset_id: assetId, p_downloader_id: viewerId });
      if (error) console.error("record_download failed:", error);
    } catch (err) {
      console.error("record_download failed:", err instanceof Error ? err.message : err);
    }
  });

  const res = NextResponse.redirect(url);
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}
