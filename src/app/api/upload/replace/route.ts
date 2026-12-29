import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { PART_SIZE_BYTES, SINGLE_PUT_MAX_BYTES, deleteStaged, presignPart, presignSinglePut, startMultipart } from "@/lib/storage/staging";
import { backendReady, deleteFileQuietly, routeFile, REFUSAL_MESSAGES } from "@/lib/storage/router";
import { hasB2Room } from "@/lib/storage/watch";
import { gateLink, linkColumns, refusalResponse, releaseUnusedSites } from "@/lib/links/gate";
import { deleteFromR2Prefix } from "@/lib/storage/r2";
import { isStagingConfigured, isScannerConfigured } from "@/lib/storage/config";
import { isBlockedFileName, safeFileName, uploadLimitsFrom } from "@/lib/upload-rules";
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

  const body = (await request.json().catch(() => null)) as {
    postId?: unknown;
    assetId?: unknown;
    file?: { name?: unknown; size?: unknown; mimeType?: unknown; label?: unknown };
    link?: { url?: unknown; label?: unknown };
    note?: unknown;
    version?: unknown;
    updateDate?: unknown;
  } | null;

  const postId = typeof body?.postId === "string" && UUID_RE.test(body.postId) ? body.postId : null;
  const assetId = typeof body?.assetId === "string" && UUID_RE.test(body.assetId) ? body.assetId : null;
  const note = typeof body?.note === "string" ? body.note.trim() : "";
  const version = typeof body?.version === "string" && body.version.trim() ? body.version.trim().slice(0, 60) : null;
  const rawDate = typeof body?.updateDate === "string" ? body.updateDate.trim() : "";
  const updateDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : null;

  if (!postId || !assetId || (!body?.file && !body?.link)) {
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

  const svc = createServiceRoleClient();
  const { data: blockedNoteLink } = await svc.rpc("blocked_link_check", { p_text: note });
  if (blockedNoteLink) {
    return NextResponse.json({ error: "This contains a link that is on the hub's block list, so it cannot be posted.", code: "blocked-link" }, { status: 400 });
  }
  const { data: post } = await svc.from("file_posts").select("id, author_id, media_type, section, aoe_curriculum").eq("id", postId).maybeSingle();
  if (!post || post.author_id !== user.id) {
    return NextResponse.json({ error: "You can only update files on your own posts." }, { status: 403 });
  }
  const { data: oldAsset } = await svc
    .from("file_assets")
    .select("id, label, original_name, is_link, storage_backend, storage_path, staging_key, game_prefix, link_hidden_reason")
    .eq("id", assetId)
    .eq("file_post_id", postId)
    .maybeSingle();
  if (!oldAsset) {
    return NextResponse.json({ error: "That file could not be found." }, { status: 404 });
  }
  if (oldAsset.link_hidden_reason === "reported") {
    return NextResponse.json({ error: "Someone on our team is looking at this link. Please try again a little later.", code: "link-under-review" }, { status: 409 });
  }

  // Link replacement: trusted site or the member's own checked website.
  if (body.link) {
    const rawUrl = typeof body.link.url === "string" ? body.link.url.trim() : "";
    const rawLabel = typeof body.link.label === "string" ? body.link.label.trim().slice(0, 120) : "";
    const safety = checkLinkSafety(rawUrl);
    if (!safety.ok) {
      if (safety.reason === "shortener_blocked") return NextResponse.json({ error: "Shortened links (such as bit.ly or tinyurl.com) are not allowed here. Please paste the full https:// link instead.", code: "link-shortener" }, { status: 400 });
      if (safety.reason === "redirector_blocked") return NextResponse.json({ error: "Redirect links (such as google.com/url or l.facebook.com) are not allowed here. Please paste the direct https:// destination link instead.", code: "link-redirector" }, { status: 400 });
      return NextResponse.json({ error: "Invalid link.", code: "link-invalid" }, { status: 400 });
    }
    const { data: hostRows } = await svc.from("approved_link_hosts").select("host").eq("active", true);
    const approved = ((hostRows ?? []) as { host: string }[]).map((h) => h.host);
    const gated = await gateLink(svc, user.id, rawUrl, approved);
    if (!gated.ok) {
      const out = refusalResponse(gated);
      return NextResponse.json(out.body, out.init);
    }
    const { host } = gated;
    const { data: blockedUrl } = await svc.rpc("blocked_link_check", { p_text: gated.url });
    if (blockedUrl) {
      return NextResponse.json({ error: "A link here is on the hub's block list.", code: "link-blocked" }, { status: 400 });
    }

    const newAssetId = randomUUID();
    const finalLabel = rawLabel || host;
    const { error: insErr } = await svc.from("file_assets").insert({
      id: newAssetId,
      file_post_id: postId,
      label: finalLabel,
      original_name: finalLabel,
      mime_type: "text/uri-list",
      size_bytes: 0,
      scan_status: "clean",
      is_link: true,
      link_url: gated.url,
      link_host: host,
      ...linkColumns(gated),
    });
    if (insErr) {
      await releaseUnusedSites(svc, [gated]);
      return NextResponse.json({ error: "Could not save the replacement link." }, { status: 500 });
    }

    // Remove the old asset and clean up any stored file.
    await svc.from("file_assets").delete().eq("id", oldAsset.id);
    await deleteFileQuietly(oldAsset.storage_backend as string | null, oldAsset.storage_path as string | null);
    if (oldAsset.staging_key) {
      await deleteStaged(oldAsset.staging_key as string).catch(() => undefined);
    }
    if (oldAsset.game_prefix) {
      await deleteFromR2Prefix(oldAsset.game_prefix as string).catch(() => undefined);
    }

    await svc.from("file_post_updates").insert({
      file_post_id: postId,
      author_id: user.id,
      note,
      version,
      update_date: updateDate,
      old_file_name: (oldAsset.original_name as string | null) ?? (oldAsset.label as string),
      new_file_name: finalLabel,
    });

    return NextResponse.json({ ok: true, mode: "link", postId, assetId: newAssetId, pending: gated.pending });
  }

  if (!isStagingConfigured || !isScannerConfigured) {
    return NextResponse.json({ error: "Uploads are not configured right now." }, { status: 503 });
  }

  const name = typeof body.file?.name === "string" ? body.file.name.trim() : "";
  const size = Number(body.file?.size);
  const mimeType = typeof body.file?.mimeType === "string" && body.file.mimeType ? body.file.mimeType : "application/octet-stream";
  const label = (typeof body.file?.label === "string" && body.file.label.trim() ? body.file.label.trim() : name).slice(0, 200);

  if (!name || !Number.isFinite(size) || size <= 0) {
    return NextResponse.json({ error: "Missing file details." }, { status: 400 });
  }

  const mediaType = (post.media_type as MediaType) || "document";
  // Same Creator panel setting as a new upload. A one-time lift is only used up by a new post.
  const { data: maxInfo } = await svc.rpc("get_upload_max_file", { p_user: user.id });
  const limits = uploadLimitsFrom(maxInfo as { normal?: number; once?: number | null; unlimited?: boolean } | null);
  const normalMax = limits.unlimited ? limits.effectiveMax : limits.normalMax;
  const route = routeFile({ sizeBytes: size, mediaType, section: post.section as string, fileName: name, mimeType, aoeCurriculum: post.aoe_curriculum === true, maxBytes: normalMax });
  if (!route.ok) {
    const code = route.code.startsWith("too-big") ? "too-big" : route.code;
    return NextResponse.json({ error: route.message, code, max: route.max }, { status: route.status });
  }

  if (isBlockedFileName(name)) {
    return NextResponse.json({ error: "That file type is not allowed.", code: "blocked-type" }, { status: 400 });
  }
  if (!backendReady(route.backend)) return NextResponse.json({ error: REFUSAL_MESSAGES.unavailable, code: "unavailable" }, { status: 503 });
  if (route.backend === "b2" && !(await hasB2Room(size))) return NextResponse.json({ error: REFUSAL_MESSAGES.storageFull, code: "storage-full" }, { status: 507 });

  const allowance = await svc.rpc("take_upload_allowance", { p_user: user.id, p_files: 1, p_bytes: size });
  const allow = allowance.data as { ok: boolean; files_left: number | null; bytes_left: number | null } | null;
  if (allowance.error || !allow) return NextResponse.json({ error: "Could not check upload allowance." }, { status: 500 });
  if (!allow.ok) {
    return NextResponse.json({ error: "Daily upload limit reached.", code: "daily-limit", filesLeft: allow.files_left, bytesLeft: allow.bytes_left }, { status: 429 });
  }

  const newAssetId = randomUUID();
  const safeName = safeFileName(name);
  const stagingKey = `staging/${postId}/${newAssetId}/${safeName}`;
  const finalBackend = route.backend;
  const finalKey = `${postId}/${newAssetId}-${safeName}`;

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
      original_name: safeName,
      mime_type: mimeType.slice(0, 120),
      size_bytes: size,
      scan_status: "uploading",
      staging_key: stagingKey,
      final_key: finalKey,
      final_backend: finalBackend,
      multipart_upload_id: multipartUploadId,
      is_game: false,
      replaces_asset_id: assetId,
    });
    if (insertErr) throw new Error(insertErr.message);

    return NextResponse.json({
      postId,
      assetId: newAssetId,
      upload: { assetId: newAssetId, label, size, type: mimeType, upload: instruction },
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

/** Clean up an unfinished replacement asset if browser upload or complete fails. */
export async function DELETE(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  const url = new URL(request.url);
  const assetId = url.searchParams.get("assetId") ?? "";
  if (!UUID_RE.test(assetId)) return NextResponse.json({ error: "Invalid asset id." }, { status: 400 });

  const svc = createServiceRoleClient();
  const { data: asset } = await svc
    .from("file_assets")
    .select("id, file_post_id, scan_status, staging_key, replaces_asset_id")
    .eq("id", assetId)
    .maybeSingle();
  if (!asset || asset.scan_status !== "uploading" || !asset.replaces_asset_id) {
    return NextResponse.json({ ok: true, skipped: true });
  }
  const { data: post } = await svc
    .from("file_posts")
    .select("id, author_id")
    .eq("id", asset.file_post_id)
    .maybeSingle();
  if (!post || post.author_id !== user.id) {
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  }
  if (asset.staging_key) await deleteStaged(asset.staging_key as string).catch(() => undefined);
  await svc.from("file_assets").delete().eq("id", assetId).eq("scan_status", "uploading");
  return NextResponse.json({ ok: true, deleted: true });
}
