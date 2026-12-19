import "server-only";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { deleteStaged } from "@/lib/storage/staging";
import { deleteFile, type StorageBackend } from "@/lib/storage/router";
import { deleteFromR2Prefix } from "@/lib/storage/r2";
import { CONTACT_EMAIL } from "@/lib/site";
import { unpackScannedGame } from "@/lib/games-unpack";
import { scanStagedFile } from "./client";

// Runs the scan of one uploaded file and records the result. Safe to call more
// than once for the same file: only one call at a time can take it.

const MAX_ATTEMPTS = 3;
const RETRY_AFTER_MS = [30_000, 90_000];
// Problems retrying cannot fix.
const FINAL_CODES = new Set(["missing", "size-mismatch", "too-big", "bad-request", "not-configured", "changed"]);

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

  const { data: post } = await db.from("file_posts").select("author_id, media_type").eq("id", asset.file_post_id).maybeSingle();
  const authorId = (post as { author_id: string } | null)?.author_id;
  const isGamePost = ["game", "app"].includes((post as { media_type?: string } | null)?.media_type ?? "");

  const outcome =
    asset.staging_key && asset.final_key && asset.size_bytes
      ? await scanStagedFile({
          assetId: asset.id,
          stagingKey: asset.staging_key,
          size: Number(asset.size_bytes),
          contentType: asset.mime_type ?? "application/octet-stream",
          finalBackend: (asset.final_backend as "r2" | "internet-archive") ?? "r2",
          finalKey: asset.final_key,
          name: asset.original_name ?? asset.label,
          allowScripts: isGamePost,
          // The sealed copy's fingerprint: the scanner refuses to scan or move a file that differs from it (AOE-SEC-01).
          expectedEtag: asset.staged_etag ?? undefined,
        })
      : ({ status: "error", code: "bad-request", message: "The file record is incomplete." } as const);

  if (outcome.status === "clean") {
    const storagePath = outcome.finalKey ?? asset.final_key;
    const storageBackend = outcome.finalBackend ?? asset.final_backend ?? "r2";
    // A game is unpacked now, after the scan, from the stored copy the scanner just
    // checked and moved, never from the upload area (AOE-SEC-01).
    let gamePrefix: string | null = null;
    if (isGamePost && storageBackend === "r2" && storagePath && /\.zip$/i.test(asset.original_name ?? "")) {
      gamePrefix = await unpackScannedGame(asset.id, storagePath);
    }
    await db
      .from("file_assets")
      .update({
        scan_status: "clean",
        storage_path: storagePath,
        storage_backend: storageBackend,
        scan_signature: null,
        scan_finished_at: new Date().toISOString(),
        ...(gamePrefix ? { is_game: true, game_prefix: gamePrefix } : {}),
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
        if (oldAsset.storage_backend === "r2" && oldAsset.storage_path) {
          await deleteFile("r2", oldAsset.storage_path as string).catch(() => undefined);
        }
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
    await db
      .from("file_assets")
      .update({ scan_status: "flagged", storage_path: null, storage_backend: null, scan_signature: outcome.signature ?? null, scan_finished_at: new Date().toISOString(), is_game: false, game_prefix: null })
      .eq("id", asset.id);
    await cleanUp();
    if (authorId) {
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

  const outcome = await scanStagedFile({ assetId: m.id, stagingKey: m.staging_key, size: Number(m.size_bytes), contentType: m.mime_type, finalBackend: "r2", finalKey: m.final_key });
  if (outcome.status === "clean") {
    await db.from("post_media").update({ scan_status: "clean", storage_path: m.final_key, storage_backend: "r2" }).eq("id", m.id);
    await deleteStaged(m.staging_key);
    return;
  }
  if (outcome.status === "flagged") {
    await db.from("post_media").update({ scan_status: "flagged", storage_path: null }).eq("id", m.id);
    await deleteStaged(m.staging_key);