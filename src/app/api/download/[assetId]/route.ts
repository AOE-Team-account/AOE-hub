import { after, NextResponse } from "next/server";
import { getViewerId } from "@/lib/auth/viewer";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { getDownloadUrl } from "@/lib/storage/router";

export async function GET(request: Request, { params }: RouteContext<"/api/download/[assetId]">) {
  const { assetId } = await params;
  const supabase = await createClient();

  // Read the member id from the signed session token here, like the signed-in pages do,
  // instead of asking the sign-in service again.
  const viewerId = await getViewerId(supabase);
  if (!viewerId) {
    return NextResponse.json({ error: "You must be signed in to download." }, { status: 401 });
  }

  // First ask with the member's own key: the row rules decide whether this member
  // may see the file at all (clean, post not deleted, author active).
  // Where it is stored is server-only (AOE-SEC-25), so that part is read with the server key,
  // together with whether the post is AOE curriculum. Both reads run side by side; the
  // server-key read is only used when the member's own read says the file may be seen.
  const [{ data: visible }, { data: asset }] = await Promise.all([
    supabase.from("file_assets").select("id, scan_status").eq("id", assetId).maybeSingle(),
    createServiceRoleClient()
      .from("file_assets")
      .select("id, file_post_id, storage_path, storage_backend, scan_status, original_name, label, file_posts(aoe_curriculum)")
      .eq("id", assetId)
      .maybeSingle(),
  ]);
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
