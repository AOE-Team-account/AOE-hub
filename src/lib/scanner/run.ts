import "server-only";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { deleteStaged } from "@/lib/storage/staging";
import { deleteFile, deleteFileQuietly, getCdnUrl, routeFile, scannerSourceFor, SIDE_CONTENT_BACKEND } from "@/lib/storage/router";
import { deleteFromR2Prefix } from "@/lib/storage/r2";
import { CONTACT_EMAIL } from "@/lib/site";
import { scanStagedFile } from "./client";

// Runs the scan of one uploaded file and records the result. Safe to call more
// than once for the same file: only one call at a time can take it.

const MAX_ATTEMPTS = 3;
const RETRY_AFTER_MS = [30_000, 90_000];
// Problems retrying cannot fix.
const FINAL_CODES = new Set(["missing", "size-mismatch", "too-big", "bad-request", "not-configured", "changed", "refused"]);

const contact = CONTACT_EMAIL ?? "info@aoe.name";

async function tell(userId: string, kind: "scan-flagged" | "scan-failed", body: string, data: Record<string, unknown>) {
  await createServiceRoleClient().from("notifications").insert({ user_id: userId, body, kind, data });
}

export async function runScan(assetId: string, attempt = 0): Promise<void> {
  const db = createServiceRoleClient();
  const { data: claimed, error } = await db.rpc("claim_scan", { p_asset: assetId });
  if (error) {
    console.error("Could not take the file for scanning:", error.message);
    return;
  }
  const asset = (claimed as { id: string; file_post_id: string; label: string; original_name: string | null; staging_key: string | null; final_key: string | null; final_backend: string | null; size_bytes: number | null; mime_type: string | null; scan_attempts: number; game_prefix: string | null; staged_etag?: string | null }[] | null)?.[0];
  if (!asset) return; // not pending, or someone else is already scanning it

  const { data: post, error: postError } = await db.from("file_posts").select("author_id, media_type, section, aoe_curriculum").eq("id", asset.file_post_id).maybeSingle();
  if (postError) {
    console.error("Could not read the post for scanning:", postError.message);
    await db.from("file_assets").update({ scan_started_at: null }).eq("id", asset.id);
    return;
  }
  const fp = post as { author_id: string; media_type: string; section: string; aoe_curriculum: boolean } | null;
  const authorId = fp?.author_id;
  // The shared rule decides again here, so a file queued before the rule changed also lands in the right place.
  const route = fp
    ? routeFile({ sizeBytes: Number(asset.size_bytes ?? 0), mediaType: fp.media_type, section: fp.section, fileName: asset.original_name ?? asset.label, mimeType: asset.mime_type, aoeCurriculum: fp.aoe_curriculum })
    : null;
  const target = route?.ok ? route.backend : null;
  if (target && target !== asset.final_backend) await db.from("file_assets").update({ final_backend: target }).eq("id", asset.id);

  const outcome =
    route && !route.ok
      ? ({ status: "error", code: "refused", message: route.message } as const)
      : asset.staging_key && asset.final_key && asset.size_bytes && target
      ? await scanStagedFile({
          assetId: asset.id,
          stagingKey: asset.staging_key,
          size: Number(asset.size_bytes),
          contentType: asset.mime_type ?? "application/octet-stream",
          finalBackend: target,
          finalKey: asset.final_key,
          name: asset.original_name ?? asset.label,
          allowScripts: false,
          // The sealed copy's fingerprint: the scanner refuses to scan or move a file that differs from it (AOE-SEC-01).
          expectedEtag: asset.staged_etag ?? undefined,
        })
      : ({ status: "error", code: "bad-request", message: "The file record is incomplete." } as const);

  if (outcome.status === "clean") {
    const storagePath = outcome.finalKey ?? asset.final_key;
    const storageBackend = target;
    await db
      .from("file_assets")
      .update({
        scan_status: "clean",
        storage_path: storagePath,
        storage_backend: storageBackend,
        scan_signature: null,
        scan_finished_at: new Date().toISOString(),
      })
      .eq("id", asset.id);
    if (asset.staging_key) await deleteStaged(asset.staging_key);
    // If this clean file replaces an earlier asset on the same post, remove the old file safely now.
    const { data: repRow } = await db.from("file_assets").select("replaces_asset_id").eq("id", asset.id).maybeSingle();
    const oldAssetId = (repRow as { replaces_asset_id?: string | null } | null)?.replaces_asset_id;
    if (oldAssetId) {
      const { data: oldAsset } = await db
        .from("file_assets")
        .select("id, storage_backend, storage_path, staging_key, game_prefix")
        .eq("id", oldAssetId)
        .eq("file_post_id", asset.file_post_id)
        .maybeSingle();
      if (oldAsset) {
        await db.from("file_assets").delete().eq("id", oldAssetId);
        await deleteFileQuietly(oldAsset.storage_backend as string | null, oldAsset.storage_path as string | null);
        if (oldAsset.staging_key) await deleteStaged(oldAsset.staging_key as string).catch(() => undefined);
        if (oldAsset.game_prefix) await deleteFromR2Prefix(oldAsset.game_prefix as string).catch(() => undefined);
      }
    }
    return;
  }

  const cleanUp = async () => {
    if (asset.staging_key) await deleteStaged(asset.staging_key);
    if (asset.game_prefix) await deleteFromR2Prefix(asset.game_prefix).catch(() => undefined);
  };

  if (outcome.status === "flagged") {
    // A refused archive is not a virus, so it reads as a failed upload and the note below says why.
    const isArchive = (outcome.signature ?? "").startsWith("AOEhub.Policy.Archive");
    await db
      .from("file_assets")
      .update({ scan_status: isArchive ? "error" : "flagged", storage_path: null, storage_backend: null, scan_signature: outcome.signature ?? null, scan_finished_at: new Date().toISOString(), is_game: false, game_prefix: null })
      .eq("id", asset.id);
    await cleanUp();
    if (authorId && isArchive) {
      await tell(
        authorId,
        "scan-failed",
        `Sorry! "${asset.label}" looks like a packed-up archive inside, so we couldn't keep it. Could you share a link to it instead?`,
        { post_id: asset.file_post_id, asset_id: asset.id }
      );
    } else if (authorId) {
      await tell(
        authorId,
        "scan-flagged",
        `A virus or something harmful was caught by our scanner in "${asset.label}". Please fix the file and upload it again, or contact us at ${contact}.`,
        { post_id: asset.file_post_id, asset_id: asset.id }
      );
    }
    return;
  }

  // The scanner could not finish.
  console.error(`Scan of ${asset.id} failed (attempt ${asset.scan_attempts}): ${outcome.code} ${outcome.message ?? ""}`);
  if (FINAL_CODES.has(outcome.code ?? "") || asset.scan_attempts >= MAX_ATTEMPTS) {
    await db
      .from("file_assets")
      .update({ scan_status: "error", storage_path: null, storage_backend: null, scan_finished_at: new Date().toISOString(), is_game: false, game_prefix: null })
      .eq("id", asset.id);
    await cleanUp();
    // The upload did not work, so it does not count against today's allowance.
    if (authorId) {
      await db.rpc("refund_upload_allowance", { p_user: authorId, p_files: 1, p_bytes: Number(asset.size_bytes ?? 0) });
      await tell(
        authorId,
        "scan-failed",
        `Your file "${asset.label}" failed to upload. Please upload it again now or after a few minutes. If you have any questions or problems, contact us at ${contact}.`,
        { post_id: asset.file_post_id, asset_id: asset.id }
      );
    }
    return;
  }

  // Let it be taken again: here after a short wait (if this process stays up), and by the scheduled job.
  await db.from("file_assets").update({ scan_started_at: null }).eq("id", asset.id);
  const wait = RETRY_AFTER_MS[Math.min(attempt, RETRY_AFTER_MS.length - 1)];
  setTimeout(() => {
    runScan(assetId, attempt + 1).catch((e) => console.error("Scan retry failed:", e instanceof Error ? e.message : e));
  }, wait);
}

/** The same for a preview video: clean -> shown; caught -> hidden for good; trouble -> tried again later, then dropped. */
export async function runPreviewScan(mediaId: string): Promise<void> {
  const db = createServiceRoleClient();
  const { data: row } = await db
    .from("post_media")
    .select("id, owner_type, owner_id, staging_key, final_key, size_bytes, mime_type, scan_status, scan_attempts, scan_started_at")
    .eq("id", mediaId)
    .maybeSingle();
  const m = row as { id: string; owner_type: string; owner_id: string; staging_key: string | null; final_key: string | null; size_bytes: number; mime_type: string; scan_status: string; scan_attempts: number; scan_started_at: string | null } | null;
  if (!m || m.scan_status !== "pending" || !m.staging_key || !m.final_key) return;
  if (m.scan_started_at && Date.now() - new Date(m.scan_started_at).getTime() < 30 * 60 * 1000) return;
  await db.from("post_media").update({ scan_started_at: new Date().toISOString(), scan_attempts: m.scan_attempts + 1 }).eq("id", m.id);

  const outcome = await scanStagedFile({ assetId: m.id, stagingKey: m.staging_key, size: Number(m.size_bytes), contentType: m.mime_type, finalBackend: SIDE_CONTENT_BACKEND, finalKey: m.final_key });
  if (outcome.status === "clean") {
    await db.from("post_media").update({ scan_status: "clean", storage_path: m.final_key, storage_backend: SIDE_CONTENT_BACKEND }).eq("id", m.id);
    await deleteStaged(m.staging_key);
    return;
  }
  if (outcome.status === "flagged") {
    await db.from("post_media").update({ scan_status: "flagged", storage_path: null }).eq("id", m.id);
    await deleteStaged(m.staging_key);
    return;
  }
  if (m.scan_attempts + 1 >= MAX_ATTEMPTS || FINAL_CODES.has(outcome.code ?? "")) {
    await db.from("post_media").delete().eq("id", m.id);
    await deleteStaged(m.staging_key);
    return;
  }
  await db.from("post_media").update({ scan_started_at: null }).eq("id", m.id);
}

// ---- Weekly re-check of stored files against fresh virus signatures ----
// Something clean today can be known as bad next week. Each stored file is read again by
// the scanner where it lives; if it is now caught, it is removed for good and the Creator
// and the member who shared it are told.
export async function runRescan(assetId: string): Promise<"clean" | "flagged" | "skipped"> {
  const db = createServiceRoleClient();
  const { data } = await db
    .from("file_assets")
    .select("id, file_post_id, label, original_name, storage_path, storage_backend, size_bytes, mime_type, scan_status, game_prefix, is_link")
    .eq("id", assetId)
    .maybeSingle();
  const a = data as { id: string; file_post_id: string; label: string; original_name: string | null; storage_path: string | null; storage_backend: string | null; size_bytes: number | null; mime_type: string | null; scan_status: string; game_prefix: string | null; is_link: boolean } | null;
  if (!a || a.scan_status !== "clean" || a.is_link || !a.storage_path || !a.storage_backend || !a.size_bytes) return "skipped";

  const source = scannerSourceFor(a.storage_backend);
  if (!source) return "skipped"; // retired storage
  const { data: post } = await db.from("file_posts").select("author_id, media_type, aoe_curriculum").eq("id", a.file_post_id).maybeSingle();
  const p = post as { author_id: string; media_type: string; aoe_curriculum: boolean } | null;
  // Through the CDN when it is set up. The pass outlasts the scanner's engine warm-up.
  const readUrl = getCdnUrl(a.storage_backend, a.storage_path, { aoeCurriculum: p?.aoe_curriculum, ttlSeconds: 1800 }) ?? undefined;
  const outcome = await scanStagedFile({
    assetId: a.id,
    stagingKey: a.storage_path,
    size: Number(a.size_bytes),
    contentType: a.mime_type ?? "application/octet-stream",
    finalBackend: "none",
    name: a.original_name ?? a.label,
    allowScripts: ["game", "app"].includes(p?.media_type ?? ""),
    source,
    readUrl,
  });

  if (outcome.status === "clean") {
    await db.from("file_assets").update({ rescanned_at: new Date().toISOString() }).eq("id", a.id);
    return "clean";
  }
  if (outcome.status === "error") {
    console.error(`Re-check of ${a.id} did not finish: ${outcome.code} ${outcome.message ?? ""}`);
    return "skipped";
  }

  // Caught now: remove it for good.
  try { await deleteFile(a.storage_backend, a.storage_path); } catch (err) { console.error("Could not delete a flagged stored file:", err instanceof Error ? err.message : err); }
  if (a.game_prefix) await deleteFromR2Prefix(a.game_prefix).catch(() => undefined);
  await db
    .from("file_assets")
    .update({ scan_status: "flagged", storage_path: null, storage_backend: null, scan_signature: outcome.signature ?? null, scan_finished_at: new Date().toISOString(), rescanned_at: new Date().toISOString(), is_game: false, game_prefix: null })
    .eq("id", a.id);
  if (p?.author_id) {
    await tell(p.author_id, "scan-flagged", `A file you shared, "${a.label}", was checked again with newer virus information and a virus or something harmful was caught. It has been removed. Please contact us at ${contact} if you have questions.`, { post_id: a.file_post_id, asset_id: a.id });
  }
  const { data: creators } = await db.from("user_roles").select("user_id").eq("role", "creator");
  for (const c of (creators ?? []) as { user_id: string }[]) {
    await db.from("notifications").insert({ user_id: c.user_id, body: `A stored file ("${a.label}") was caught by the weekly virus re-check (${outcome.signature ?? "unknown"}) and removed.`, kind: "scan-flagged", data: { post_id: a.file_post_id, asset_id: a.id } });
  }
  return "flagged";
}
