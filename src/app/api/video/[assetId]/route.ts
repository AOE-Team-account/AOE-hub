import { NextResponse } from "next/server";
import { getViewerId } from "@/lib/auth/viewer";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { getR2PlaybackUrl } from "@/lib/storage/r2";
import { getB2PlaybackUrl } from "@/lib/storage/b2";
import { videoTypeFor } from "@/lib/video-type";

export const runtime = "nodejs";

// Plays a scanned-clean MP4/WebM file post inside the page (<video controls>).
// Same access rules as a download: signed-in member, file visible to them, scan clean.
// The download route and CDN keep forcing "attachment" + application/octet-stream;
// this separate route only ever hands out MP4/WebM as inline video.

export async function GET(_request: Request, { params }: { params: Promise<{ assetId: string }> }) {
  const { assetId } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(assetId)) {
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  }
  const supabase = await createClient();
  const [viewerId, { data: visible }] = await Promise.all([
    getViewerId(supabase),
    supabase.from("file_assets").select("id, scan_status").eq("id", assetId).maybeSingle(),
  ]);
  if (!viewerId) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  if (!visible || visible.scan_status !== "clean") return NextResponse.json({ error: "Not found." }, { status: 404 });

  const { data: asset } = await createServiceRoleClient()
    .from("file_assets")
    .select("storage_path, storage_backend, scan_status, original_name, label, mime_type, is_link")
    .eq("id", assetId)
    .maybeSingle();
  if (!asset || asset.scan_status !== "clean" || asset.is_link || !asset.storage_path) {
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  }
  const type = videoTypeFor(String(asset.original_name || asset.label || ""), String(asset.mime_type || ""));
  if (!type) return NextResponse.json({ error: "Not a video." }, { status: 415 });

  let url: string;
  if (asset.storage_backend === "r2") url = await getR2PlaybackUrl(asset.storage_path as string, type);
  else if (asset.storage_backend === "b2") url = await getB2PlaybackUrl(asset.storage_path as string, type);
  else return NextResponse.json({ error: "Not found." }, { status: 404 });

  const res = NextResponse.redirect(url);
  res.headers.set("Cache-Control", "private, no-store");
  res.headers.set("X-Content-Type-Options", "nosniff");
  return res;
}
