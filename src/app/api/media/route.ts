import { randomUUID } from "node:crypto";
import { NextResponse, after } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { uploadFile, deleteFile, SIDE_CONTENT_BACKEND } from "@/lib/storage/router";
import { putStaged, deleteStaged } from "@/lib/storage/staging";
import { runPreviewScan } from "@/lib/scanner/run";
import { isScannerConfigured, isStagingConfigured } from "@/lib/storage/config";
import { cleanPlacement, MEDIA_LIMITS } from "@/lib/media";
import { compressPostImage } from "@/lib/media-process";
import { parseMp4DurationSeconds } from "@/lib/video-duration";
import { refuseCrossSite } from "@/lib/origin-guard";

export const runtime = "nodejs";
export const maxDuration = 120;

// Optional preview pictures (up to 4, auto-resized to <=1200x1200 px and <=1 MB) and short videos
// (up to 2 on file posts, <=5 min, <=50 MB) for a post the caller owns (Experience, Buzzora, or File).
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function looksLikeVideo(buf: Buffer): "mp4" | "webm" | null {
  if (buf.length > 12 && buf.subarray(4, 8).toString("latin1") === "ftyp") return "mp4";
  if (buf.length > 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return "webm";
  return null;
}

export async function POST(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "You must be signed in." }, { status: 401 });

  const form = await request.formData();
  const ownerType = form.get("ownerType")?.toString();
  const ownerId = form.get("ownerId")?.toString() ?? "";
  const placement = cleanPlacement(form.get("placement")?.toString());
  const file = form.get("file");
  if ((ownerType !== "file" && ownerType !== "experience") || !UUID.test(ownerId) || !(file instanceof File)) {
    return NextResponse.json({ error: "Missing fields." }, { status: 400 });
  }

  const svc = createServiceRoleClient();
  // Verify ownership. For Buzzora posts written by a Watcher/Creator, author_id is the AOEhub system
  // user and posted_by holds the real author's user id.
  let ownsPost = false;
  if (ownerType === "file") {
    const { data: post } = await supabase.from("file_posts").select("id").eq("id", ownerId).eq("author_id", user.id).maybeSingle();
    ownsPost = Boolean(post);
  } else {
    const { data: post } = await svc.from("experience_posts").select("id, author_id, posted_by").eq("id", ownerId).maybeSingle();
    ownsPost = Boolean(post && (post.author_id === user.id || post.posted_by === user.id));
  }
  if (!ownsPost) return NextResponse.json({ error: "That post is not yours." }, { status: 403 });

  const { data: existing } = await svc.from("post_media").select("kind").eq("owner_type", ownerType).eq("owner_id", ownerId);
  const images = (existing ?? []).filter((m) => m.kind === "image").length;
  const videos = (existing ?? []).filter((m) => m.kind === "video").length;

  const buffer = Buffer.from(await file.arrayBuffer());
  const video = looksLikeVideo(buffer);
  const isVideo = video !== null;

  if (isVideo) {
    if (ownerType !== "file") return NextResponse.json({ error: "A post can have pictures only.", code: "no-video" }, { status: 400 });
    if (buffer.length > MEDIA_LIMITS.videoBytes) return NextResponse.json({ error: "That video is too big.", code: "video-too-big" }, { status: 413 });
    if (videos >= MEDIA_LIMITS.fileVideos) return NextResponse.json({ error: "Too many videos.", code: "too-many" }, { status: 400 });
    if (video === "mp4") {
      const seconds = parseMp4DurationSeconds(buffer);
      if (seconds !== null && seconds > MEDIA_LIMITS.videoSeconds) {
        return NextResponse.json({ error: "Videos must be 5 minutes or shorter.", code: "video-too-long" }, { status: 400 });
      }
    }
  } else {
    if (buffer.length > MEDIA_LIMITS.imageInputBytes) return NextResponse.json({ error: "That picture is too big.", code: "image-too-big" }, { status: 413 });
    const max = ownerType === "file" ? MEDIA_LIMITS.fileImages : MEDIA_LIMITS.experienceImages;
    if (images >= max) return NextResponse.json({ error: "Too many pictures.", code: "too-many" }, { status: 400 });
  }

  const allowance = await svc.rpc("take_upload_allowance", { p_user: user.id, p_files: 1, p_bytes: buffer.length });
  const allow = allowance.data as { ok: boolean; files_left: number | null; bytes_left: number | null } | null;
  if (allowance.error || !allow) return NextResponse.json({ error: "Could not check your upload allowance." }, { status: 500 });
  if (!allow.ok) return NextResponse.json({ error: "Daily upload limit reached.", code: "daily-limit", filesLeft: allow.files_left, bytesLeft: allow.bytes_left }, { status: 429 });
  const refund = () => svc.rpc("refund_upload_allowance", { p_user: user.id, p_files: 1, p_bytes: buffer.length });

  let outBuffer: Buffer;
  let mime: string;
  let ext: string;
  if (isVideo) {
    outBuffer = buffer;
    mime = video === "mp4" ? "video/mp4" : "video/webm";
    ext = video;
  } else {
    try {
      const processed = await compressPostImage(buffer);
      outBuffer = processed.buffer;
      mime = processed.mime;
      ext = processed.ext;
    } catch {
      await refund();
      return NextResponse.json({ error: "That does not look like a picture.", code: "not-image" }, { status: 400 });
    }
  }

  // Stage & virus-scan BOTH images and videos asynchronously in the background via ClamAV (runPreviewScan)
  // whenever the scanner & staging bucket are configured, so multi-image posts never hang on scanner cold starts.
  const useAsyncScan = isVideo || (isScannerConfigured && isStagingConfigured);
  const key = `previews/${ownerType}/${ownerId}/${randomUUID()}.${ext}`;
  try {
    if (useAsyncScan) await putStaged(key, outBuffer, mime);
    else await uploadFile(SIDE_CONTENT_BACKEND, key, outBuffer, mime);
  } catch (err) {
    console.error("Preview upload failed:", err instanceof Error ? err.message : err);
    await refund();
    return NextResponse.json({ error: "Could not store the preview." }, { status: 500 });
  }

  const scanStatus: "clean" | "pending" = useAsyncScan ? "pending" : "clean";
  const { data: row, error } = await svc.from("post_media").insert({
    owner_type: ownerType,
    owner_id: ownerId,
    kind: isVideo ? "video" : "image",
    placement: isVideo ? "center" : placement,
    storage_backend: SIDE_CONTENT_BACKEND,
    storage_path: useAsyncScan ? null : key,
    staging_key: useAsyncScan ? key : null,
    final_key: useAsyncScan ? key : null,
    mime_type: mime,
    size_bytes: outBuffer.length,
    scan_status: scanStatus,
    sort_order: images + videos,
  }).select("id").single();
  if (error || !row) {
    console.error("Could not record preview:", error?.message);
    try { if (useAsyncScan) await deleteStaged(key); else await deleteFile("r2", key); } catch { /* nothing more to do */ }
    await refund();
    return NextResponse.json({ error: "Could not save the preview." }, { status: 500 });
  }
  if (useAsyncScan) after(() => runPreviewScan(row.id).catch((e) => console.error("Preview scan failed to run:", e instanceof Error ? e.message : e)));
  return NextResponse.json({ id: row.id, kind: isVideo ? "video" : "image", scanStatus, placement: isVideo ? "center" : placement });
}
