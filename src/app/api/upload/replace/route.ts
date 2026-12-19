import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { prepareStagedUpload } from "@/lib/storage/staging";
import { chooseBackend } from "@/lib/storage/router";
import { checkFileName, maxSizeFor, LARGE_ARCHIVE_THRESHOLD_BYTES } from "@/lib/upload-rules";
import { GAME_MAX_BYTES } from "@/lib/games";
import { refuseCrossSite } from "@/lib/origin-guard";
import type { MediaType } from "@/lib/types";

export const runtime = "nodejs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "You must be signed in." }, { status: 401 });

  const body = (await request.json().catch(() => null)) as {
    postId?: unknown;
    assetId?: unknown;
    file?: { name?: unknown; size?: unknown; mimeType?: unknown; label?: unknown };
    note?: unknown;
    version?: unknown;
    updateDate?: unknown;
    internetArchiveConsent?: unknown;
  } | null;

  const postId = typeof body?.postId === "string" && UUID_RE.test(body.postId) ? body.postId : null;
  const assetId = typeof body?.assetId === "string" && UUID_RE.test(body.assetId) ? body.assetId : null;
  const note = typeof body?.note === "string" ? body.note.trim() : "";
  const version = typeof body?.version === "string" && body.version.trim() ? body.version.trim().slice(0, 60) : null;
  const rawDate = typeof body?.updateDate === "string" ? body.updateDate.trim() : "";
  const updateDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : null;
  const iaConsent = body?.internetArchiveConsent === true;

  if (!postId || !assetId || !body?.file) {
    return NextResponse.json({ error: "Missing required fields." }, { status: 400 });
  }
  if (note.length < 1 || note.length > 2000) {
    return NextResponse.json({ error: "Please write a short note explaining what you updated (1–2000 characters).", code: "note-required" }, { status: 400 });
  }

  const name = typeof body.file.name === "string" ? body.file.name.trim() : "";
  const size = Number(body.file.size);
  const mimeType = typeof body.file.mimeType === "string" && body.file.mimeType ? body.file.mimeType : "application/octet-stream";
  const label = (typeof body.file.label === "string" && body.file.label.trim() ? body.file.label.trim() : name).slice(0, 200);

  if (!name || !Number.isFinite(size) || size <= 0) {
    return NextResponse.json({ error: "Missing file details." }, { status: 400 });
  }

  // Verify author owns the file post and the target asset belongs to it (and is a file, not a link).
  const svc = createServiceRoleClient();
  const { data: post } = await svc.from("file_posts").select("id, author_id, media_type").eq("id", postId).maybeSingle();
  if (!post || post.author_id !== user.id) {
    return NextResponse.json({ error: "You can only update files on your own posts." }, { status: 403 });
  }
  const { data: oldAsset } = await svc
    .from("file_assets")
    .select("id, label, original_name, is_link")
    .eq("id", assetId)
    .eq("file_post_id", postId)
    .maybeSingle();
  if (!oldAsset || oldAsset.is_link) {
    return NextResponse.json({ error: "That file could not be found." }, { status: 404 });
  }

  const mediaType = (post.media_type as MediaType) || "document";
  const isGame = mediaType === "game" || mediaType === "app";

  const badName = checkFileName(name, { allowGame: isGame });
  if (badName) return NextResponse.json({ error: badName, code: "bad-filename" }, { status: 400 });

  const normalMax = isGame ? GAME_MAX_BYTES : maxSizeFor(mediaType);
  if (size > normalMax) {
    return NextResponse.json({ error: "This file is too big.", code: "too-big", max: normalMax }, { status: 413 });
  }
  if (!isGame && size > LARGE_ARCHIVE_THRESHOLD_BYTES && !iaConsent) {
    return NextResponse.json(
      { error: "Please agree to the Internet Archive notice for files over 50 MB.", code: "ia-consent-required" },
      { status: 400 }
    );
  }

  // Check blocked links on update note
  const { data: blockedLink } = await svc.rpc("blocked_link_check", { p_text: note });
  if (blockedLink) {
    return NextResponse.json({ error: "A link in your update note is on the hub's block list.", code: "link-blocked" }, { status: 400 });
  }

  // Check daily allowance
  const allowance = await svc.rpc("take_upload_allowance", { p_user: user.id, p_files: 1, p_bytes: size });
  const allow = allowance.data as { ok: boolean; files_left: number | null; bytes_left: number | null } | null;
  if (allowance.error || !allow) return NextResponse.json({ error: "Could not check upload allowance." }, { status: 500 });
  if (!allow.ok) {
    return NextResponse.json({ error: "Daily upload limit reached.", code: "daily-limit", filesLeft: allow.files_left, bytesLeft: allow.bytes_left }, { status: 429 });
  }

  const newAssetId = randomUUID();
  const safeName = name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120) || "file";
  const stagingKey = `staging/${postId}/${newAssetId}/${safeName}`;
  const finalBackend = isGame ? "r2" : chooseBackend(size);
  const finalKey = `files/${postId}/${newAssetId}/${safeName}`;

  try {
    const instruction = await prepareStagedUpload(stagingKey, size, mimeType);
    const { error: insertErr } = await svc.from("file_assets").insert({
      id: newAssetId,
      file_post_id: postId,
      label,
      original_name: name.slice(0, 200),
      mime_type: mimeType.slice(0, 120),
      size_bytes: size,
      scan_status: "uploading",
      staging_key: stagingKey,
      final_key: finalKey,
      final_backend: finalBackend,
      multipart_upload_id: instruction.mode === "multipart" ? instruction.uploadId : null,
      is_game: isGame && /\.zip$/i.test(name),
      replaces_asset_id: assetId,
    });
    if (insertErr) throw new Error(insertErr.message);

    return NextResponse.json({
      postId,
      assetId: newAssetId,
      upload: { assetId: newAssetId, ...instruction },
      replaceMeta: {
        note,
        version,
        updateDate,
        oldFileName: (oldAsset.original_name as string | null) ?? (oldAsset.label as string),
        newFileName: name.slice(0, 200),
      },
    });
  } catch (err) {
    await svc.rpc("refund_upload_allowance", { p_user: user.id, p_files: 1, p_bytes: size });
    console.error("Replace upload init failed:", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Could not start the file replacement." }, { status: 500 });
  }
}
