import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { getDownloadUrl } from "@/lib/storage/router";

export async function GET(request: Request, { params }: RouteContext<"/api/download/[assetId]">) {
  const { assetId } = await params;
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "You must be signed in to download." }, { status: 401 });
  }

  // First ask with the member's own key: the row rules decide whether this member
  // may see the file at all (clean, post not deleted, author active).
  const { data: visible } = await supabase.from("file_assets").select("id, scan_status").eq("id", assetId).maybeSingle();
  if (!visible || visible.scan_status !== "clean") {
    return NextResponse.json({ error: "This file isn't available for download." }, { status: 404 });
  }
  // Where it is stored is server-only (AOE-SEC-25), so that part is read with the server key.
  const { data: asset } = await createServiceRoleClient()
    .from("file_assets")
    .select("id, file_post_id, storage_path, storage_backend, scan_status, original_name, label")
    .eq("id", visible.id)
    .maybeSingle();

  if (!asset || asset.scan_status !== "clean" || !asset.storage_path || !asset.storage_backend) {
    return NextResponse.json({ error: "This file isn't available for download." }, { status: 404 });
  }

  const { data: post } = await createServiceRoleClient().from("file_posts").select("aoe_curriculum").eq("id", asset.file_post_id).maybeSingle();
  const url = await getDownloadUrl(asset.storage_backend as string, asset.storage_path, asset.original_name || asset.label, { aoeCurriculum: post?.aoe_curriculum === true });

  // Count the download before sending the redirect (see record_download() in schema.sql),
  // so the number is saved by the time the file page looks again. A slow count is given
  // at most 3 seconds, so it can never hold a download back for long.
  try {
    const counted = Promise.resolve(createServiceRoleClient().rpc("record_download", { p_asset_id: assetId, p_downloader_id: user.id })).then(({ error }) => {
      if (error) console.error("record_download failed:", error);
    });
    await Promise.race([counted, new Promise((resolve) => setTimeout(resolve, 3000))]);
  } catch (err) {
    console.error("record_download failed:", err instanceof Error ? err.message : err);
  }

  const res = NextResponse.redirect(url);
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}
