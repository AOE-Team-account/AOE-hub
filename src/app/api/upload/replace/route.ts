import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { PART_SIZE_BYTES, SINGLE_PUT_MAX_BYTES, presignPart, presignSinglePut, startMultipart } from "@/lib/storage/staging";
import { chooseStorageBackend } from "@/lib/storage/router";
import { isStagingConfigured, isScannerConfigured } from "@/lib/storage/config";
import { DEFAULT_MAX_FILE_BYTES, LARGE_ARCHIVE_THRESHOLD_BYTES, isBlockedFileName, safeFileName } from "@/lib/upload-rules";
import { GAME_MAX_BYTES } from "@/lib/games";
import { refuseCrossSite } from "@/lib/origin-guard";
import { checkLinkSafety } from "@/lib/links/safety";
import type { MediaType } from "@/lib/types";

export const runtime = "nodejs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "You must be signed in." }, { status: 401 });
  if (!isStagingConfigured || !isScannerConfigured) {
    return NextResponse.json({ error: "Uploads are not configured right now." }, { status: 503 });
  }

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
  const noteCheck = checkLinkSafety(note);
  if (!noteCheck.ok) {
    const msg =
      noteCheck.reason === "https_required"
        ? "Only https:// links are allowed here. Please change http:// to https://."
        : noteCheck.reason === "shortener_blocked"
          ? "Shortened links are not allowed here. Please paste the full https:// link."
          : "Redirect links are not allowed here. Please paste the direct https:// destination link.";
    return NextResponse.json({ error: msg, code: noteCheck.reason }, { status: 400 });
  }

  const name = typeof body.file.name === "string" ? body.file.name.trim() : "";
  const size = Number(body.file.size);
  const mimeType = typeof body.file.mimeType === "string" && body.file.mimeType ? body.file.mimeType : "application/octet-stream";
  const label = (typeof body.file.label === "string" && body.file.label.trim() ? body.file.label.trim() : name).slice(0, 200);

  if (!name || !Number.isFinite(size) || size <= 0) {
    return NextResponse.json({ error: "Missing file details." }, { status: 400 });
  }

  const svc = createServiceRoleClient();
  const { data: blockedNoteLink } = await svc.rpc("blocked_link_check", { p_text: note });
  if (blockedNoteLink) {
    return NextResponse.json({ error: "This contains a link that is on the hub's block list, so it cannot be posted.", code: "blocked-link" }, { status: 400 });
  }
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

  if (isBlockedFileName(name)) {
    return NextResponse.json({ error: "That file type is not allowed.", code: "blocked-type" }, { status: 400 });
  }

  const normalMax = isGame ? GAME_MAX_BYTES : DEFAULT_MAX_FILE_BYTES;
  if (size > normalMax) {
    return NextResponse.json({ error: "This file is too big.", code: "too-big", max: normalMax }, { status: 413 });
  }
  if (!isGame && size > LARGE_ARCHIVE_THRESHOLD_BYTES && !iaConsent) {
    return NextResponse.json(
      { error: "Please agree to the Internet Archive notice for files over 50 MB.", code: "ia-consent-required" },
      { status: 400 }
    );
  }

  const { data: blockedLink } = await svc.rpc("blocked_link_check", { p_text: note });
  if (blockedLink) {
    return NextResponse.json({ error: "A link in your update note is on the hub's block list.", code: "link-blocked" }, { status: 400 });
  }

  const allowance = await svc.rpc("take_upload_allowance", { p_user: user.id, p_files: 1, p_bytes: size });
  const allow = allowance.data as { ok: boolean; files_left: number | null; bytes_left: number | null } | null;
  if (allowance.error || !allow) return NextResponse.json({ error: "Could not check upload allowance." }, { status: 500 });
  if (!allow.ok) {
    return NextResponse.json({ error: "Daily upload limit reached.", code: "daily-limit", filesLeft: allow.files_left, bytesLeft: allow.bytes_left }, { status: 429 });
  }

  const newAssetId = randomUUID();
  const safeName = safeFileName(name);
  const stagingKey = `staging/${postId}/${newAssetId}/${safeName}`;
  const finalBackend = isGame ? "r2" : chooseStorageBackend(size);
  const finalKey = `files/${postId}/${newAssetId}/${safeName}`;

  try {
    let instruction: { mode: "single"; url: string } | { mode: "multipart"; partSize: number; urls: string[] };
    let multipartUploadId: string | null = null;
    if (size <= SINGLE_PUT_MAX_BYTES) {
      instruction = { mode: "single", url: await presignSinglePut(stagingKey, mimeType) };
    } else {
      multipartUploadId = await startMultipart(stagingKey, mimeType);
      const count = Math.ceil(size / PART_SIZE_BYTES);
      const urls = await Promise.all(
        Array.from({ length: count }, (_, idx) => presignPart(stagingKey, multipartUploadId!, idx + 1))
      );
      instruction = { mode: "multipart", partSize: PART_SIZE_BYTES, urls };
    }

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
      multipart_upload_id: multipartUploadId,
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
