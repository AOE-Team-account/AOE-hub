import { NextResponse } from "next/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { deleteFile, type StorageBackend } from "@/lib/storage/router";
import { abortMultipart, deleteStaged } from "@/lib/storage/staging";
import { deleteFromR2Prefix } from "@/lib/storage/r2";
import { isCronRequest } from "@/lib/server-secrets";

export const runtime = "nodejs";

// Erases for good whatever has sat in the trash, or in a deleted account, for
// more than 30 days (decided by Clara, 2026-10-11): first the stored files,
// then the database rows. Consent records are kept (policy item 1) and purged
// separately, years later. Not wired to a scheduler yet (Phase 7, with the
// other cron routes); safe to call by hand with the CRON_SECRET bearer token.
const RETENTION_DAYS = 30;

export async function POST(request: Request) {
  if (!isCronRequest(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const supabase = createServiceRoleClient();

  // Policy item 3 timers first (a purge problem must not delay a legal reminder):
  // reminders to the Creator about counter-notices and overdue appeals. It never
  // restores anything by itself and never puts personal details in a notification.
  const { data: timers, error: timerError } = await supabase.rpc("process_takedown_timers");
  if (timerError) console.error("purge-trash: takedown timers failed:", timerError.message);
  // Policy item 9: remind the Creator about Canadian notices not yet forwarded.
  const { data: canadianReminders, error: caRemindError } = await supabase.rpc("canadian_notice_reminders");
  if (caRemindError) console.error("purge-trash: Canadian notice reminders failed:", caRemindError.message);
  // Decisions that stay with the Creator (strike limit, overdue counter-notice restore):
  // a reminder every 7 days while they wait. Penalties and holds never need this job to
  // end: every check compares its stored end time with now() (Carita, 27 Nov 5:04 PM).
  const { data: decisionReminders, error: decisionError } = await supabase.rpc("policy_decision_reminders");
  if (decisionError) console.error("purge-trash: decision reminders failed:", decisionError.message);

  // Items removed after a copyright notice stay while they may have to be put back
  // (the database also refuses to delete those rows); keep their stored bytes too.
  const { data: held, error: heldError } = await supabase.rpc("takedown_held_storage_ids");
  if (heldError) {
    console.error("purge-trash: listing held files failed:", heldError.message);
    return NextResponse.json({ error: "Could not list held files." }, { status: 500 });
  }
  const heldIds = new Set(((held ?? []) as unknown[]).map((h) => (typeof h === "string" ? h : String(Object.values(h as object)[0]))));
  const { data: files, error: listError } = await supabase.rpc("list_expired_storage", { p_days: RETENTION_DAYS });
  if (listError) {
    console.error("purge-trash: listing files failed:", listError.message);
    return NextResponse.json({ error: "Could not list expired files." }, { status: 500 });
  }

  // Delete the stored bytes first. If any fails we stop before touching the
  // database, so a retry still knows which files to remove.
  let removedFiles = 0;
  for (const f of (files ?? []) as { asset_id: string; storage_backend: StorageBackend | null; storage_path: string | null; game_prefix: string | null }[]) {
    if (heldIds.has(f.asset_id)) continue;
    try {
      if (f.storage_backend && f.storage_path) await deleteFile(f.storage_backend, f.storage_path);
      if (f.game_prefix) await deleteFromR2Prefix(f.game_prefix);
      removedFiles += 1;
    } catch (err) {
      console.error(`purge-trash: could not delete ${f.storage_backend}:${f.storage_path}:`, err instanceof Error ? err.message : err);
      return NextResponse.json({ error: "Could not delete a stored file; nothing else was erased.", removedFiles }, { status: 500 });
    }
  }

  const { data, error } = await supabase.rpc("purge_expired", { p_days: RETENTION_DAYS });
  if (error) {
    console.error("purge-trash: purge failed:", error.message);
    return NextResponse.json({ error: "Purge failed.", removedFiles }, { status: 500 });
  }

  // "I agree" records outlive the account (policy item 1): they go only when the
  // retention after closing has passed (hub_settings consent_retention_after_close_days,
  // 1 year by default (Carita, 27 Nov 2026); the database never uses less than 365 days).
  const { data: consent, error: consentError } = await supabase.rpc("purge_closed_consent_records");
  if (consentError) {
    console.error("purge-trash: consent purge failed:", consentError.message);
    return NextResponse.json({ error: "Consent purge failed.", removedFiles, ...(data as object) }, { status: 500 });
  }

  // Copyright strikes and banned-email hashes (policy item 2) also outlive the account;
  // they go when their own retention has passed (hub_settings; never under 365 days).
  const { data: strikes, error: strikeError } = await supabase.rpc("purge_closed_strike_records");
  if (strikeError) {
    console.error("purge-trash: strike purge failed:", strikeError.message);
    return NextResponse.json({ error: "Strike purge failed.", removedFiles, ...(data as object), ...(consent as object) }, { status: 500 });
  }
  // Counter-notices, copyright appeals and content-state history (policy item 3).
  const { data: takedown, error: takedownError } = await supabase.rpc("purge_closed_takedown_records");
  if (takedownError) {
    console.error("purge-trash: takedown purge failed:", takedownError.message);
    return NextResponse.json({ error: "Takedown record purge failed.", removedFiles, ...(data as object) }, { status: 500 });
  }
  // Reports, appeals, warnings, restrictions, item notices and decisions about an
  // erased account were copied to moderation_archive by the database (Leo section
  // 0.5); they go 1 year after the account closed (hub setting, never under 365 days).
  const { data: moderation, error: moderationError } = await supabase.rpc("purge_closed_moderation_records");
  if (moderationError) {
    console.error("purge-trash: moderation archive purge failed:", moderationError.message);
    return NextResponse.json({ error: "Moderation archive purge failed.", removedFiles, ...(data as object) }, { status: 500 });
  }
  // Policy item 4: baseless-notice records and notice senders' personal details,
  // 1 year after our decision (hub settings, never under 365 days).
  const { data: senders, error: senderError } = await supabase.rpc("purge_notice_sender_records");
  if (senderError) {
    console.error("purge-trash: notice-sender purge failed:", senderError.message);
    return NextResponse.json({ error: "Notice-sender purge failed.", removedFiles, ...(data as object) }, { status: 500 });
  }
  // Policy item 9: Canadian identifying records, 6 months from receipt (12 with a
  // reported court action; legal minimums). They are not tied to the account.
  const { data: canadian, error: canadianError } = await supabase.rpc("purge_canadian_notice_records");
  if (canadianError) {
    console.error("purge-trash: Canadian notice purge failed:", canadianError.message);
    return NextResponse.json({ error: "Canadian notice purge failed.", removedFiles, ...(data as object) }, { status: 500 });
  }
  // Policy item 10: erasure tombstones (ids only) older than the oldest backup (1 year).
  // Re-applying them after a restore is never done here: a person does it (RESTORE.md).
  const { data: tombstones, error: tombstoneError } = await supabase.rpc("purge_erasure_tombstones");
  if (tombstoneError) {
    console.error("purge-trash: tombstone purge failed:", tombstoneError.message);
    return NextResponse.json({ error: "Tombstone purge failed.", removedFiles, ...(data as object) }, { status: 500 });
  }
  // Clean up abandoned incomplete uploads (older than 4 hours) so staging and DB stay clean.
  let abandonedPurged = 0;
  const { data: abandoned, error: abandonedError } = await supabase.rpc("purge_abandoned_uploads");
  if (abandonedError) {
    console.error("purge-trash: abandoned uploads purge failed:", abandonedError.message);
  } else if (Array.isArray(abandoned) && abandoned.length > 0) {
    const rows = abandoned as { post_id: string; author_id: string; staging_key: string | null; multipart_upload_id: string | null; size_bytes: number }[];
    abandonedPurged = new Set(rows.map((r) => r.post_id)).size;
    for (const row of rows) {
      if (row.staging_key) {
        if (row.multipart_upload_id) await abortMultipart(row.staging_key, row.multipart_upload_id).catch(() => null);
        await deleteStaged(row.staging_key).catch(() => null);
      }
      if (row.author_id && row.size_bytes > 0) {
        await supabase.rpc("refund_upload_allowance", { p_user: row.author_id, p_files: 1, p_bytes: Number(row.size_bytes) });
      }
    }
  }

  return NextResponse.json({ removedFiles, abandonedUploadsPurged: abandonedPurged, ...(data as object), ...(consent as object), ...(strikes as object),
    erasure_tombstones_purged: tombstones ?? 0,
    takedown_timers: timers ?? null, takedown_purge: takedown, ...(moderation as object), ...(senders as object),
    canadian_reminders: canadianReminders ?? null, decision_reminders: decisionReminders ?? null, canadian_notice_records_purged: canadian ?? 0 });
}
