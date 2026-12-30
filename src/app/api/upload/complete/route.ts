import { NextResponse, after } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { finishMultipart, deleteStaged, readSealedHead, sealStaged, abortMultipart, hashSealed, UPLOAD_LINK_MAX_SECONDS } from "@/lib/storage/staging";
import { inspectDangerousMagicBytes } from "@/lib/file-magic";
import { isRefusedArchiveContent } from "@/lib/upload-rules";
import { REFUSAL_MESSAGES } from "@/lib/storage/router";
import { runScan } from "@/lib/scanner/run";
import { refuseCrossSite } from "@/lib/origin-guard";
import { checkLinkSafety } from "@/lib/links/safety";

export const runtime = "nodejs";
export const maxDuration = 300;

// Step 2 of an upload: the browser says every file has been sent. This joins
// the parts of big files, checks that what arrived is what was announced, seals
// the file under a new key no upload link points at (so it cannot be swapped
// after this point; AOE-SEC-01), refuses packed archives, and starts the virus scan.
// The file stays hidden (and the member is told it is being scanned) until the
// scan says it is clean.

interface PartIn { PartNumber: number; ETag: string }

export async function POST(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "You must be signed in." }, { status: 401 });

  let body: { postId?: unknown; files?: { assetId?: unknown; parts?: unknown }[]; replaceMeta?: { note?: string; version?: string | null; updateDate?: string | null; oldFileName?: string | null; newFileName?: string | null } };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  const postId = typeof body.postId === "string" ? body.postId : "";
  const wanted = (Array.isArray(body.files) ? body.files : []).slice(0, 25);
  if (!postId || wanted.length === 0) return NextResponse.json({ error: "Invalid request." }, { status: 400 });

  const svc = createServiceRoleClient();
  // Read the post and its waiting files together instead of one after another.
  const [{ data: post }, { data: assetRows }] = await Promise.all([
    svc.from("file_posts").select("id, author_id, media_type, upload_status, uses_one_time_lift").eq("id", postId).maybeSingle(),
    svc
      .from("file_assets")
      .select("id, file_post_id, label, size_bytes, staging_key, multipart_upload_id, scan_status, original_name, created_at")
      .eq("file_post_id", postId),
  ]);
  if (!post || post.author_id !== user.id) return NextResponse.json({ error: "Not found." }, { status: 404 });
  const assetsById = new Map(((assetRows ?? []) as Record<string, unknown>[]).map((a) => [a.id as string, a]));
  // Original staging copies that were sealed: removed after the answer is sent.
  const sealedOriginals: string[] = [];

  type FileResult = { assetId: string; status: "pending" | "failed"; code?: string; error?: string };
  const results: FileResult[] = [];
  const toScan: string[] = [];

  // Check the files side by side (at most 4 at a time) instead of one after another.
  // Each file still gets every check below, in the same order, and results keep the request order.
  const perFile: { results: FileResult[]; toScan: string[]; sealedOriginals: string[] }[] = wanted.map(() => ({ results: [], toScan: [], sealedOriginals: [] }));
  const checkOne = async (w: (typeof wanted)[number], own: (typeof perFile)[number]) => {
    const results = own.results;
    const toScan = own.toScan;
    const sealedOriginals = own.sealedOriginals;
    const assetId = typeof w.assetId === "string" ? w.assetId : "";
    const asset = assetsById.get(assetId) as
      | { id: string; file_post_id: string; label: string; size_bytes: number | null; staging_key: string | null; multipart_upload_id: string | null; scan_status: string; original_name: string | null; created_at: string }
      | undefined;
    if (!asset || asset.file_post_id !== postId || asset.scan_status !== "uploading" || !asset.staging_key) {
      results.push({ assetId, status: "failed", code: "not-found", error: "That file is not waiting for an upload." });
      return;
    }

    let stagingKey = asset.staging_key as string;
    const fail = async (code: string, message: string) => {
      if (asset.multipart_upload_id) await abortMultipart(asset.staging_key as string, asset.multipart_upload_id);
      await deleteStaged(asset.staging_key as string);
      if (stagingKey !== asset.staging_key) await deleteStaged(stagingKey);
      await svc.from("file_assets").update({ scan_status: "error", scan_finished_at: new Date().toISOString() }).eq("id", asset.id);
      await svc.rpc("refund_upload_allowance", { p_user: user.id, p_files: 1, p_bytes: Number(asset.size_bytes ?? 0) });
      results.push({ assetId, status: "failed", code, error: message });
    };

    // Upload links last at most UPLOAD_LINK_MAX_SECONDS (AOE-INF-11). A "complete" that comes
    // later than that (plus a little slack) is refused: whatever is in staging was not sent
    // through a link handed out for this upload session.
    if (Date.now() - new Date(asset.created_at as string).getTime() > (UPLOAD_LINK_MAX_SECONDS + 30 * 60) * 1000) {
      await fail("expired", "This upload took too long. Please upload the file again.");
      return;
    }

    try {
      if (asset.multipart_upload_id) {
        const parts = Array.isArray(w.parts) ? (w.parts as PartIn[]) : [];
        const clean = parts
          .filter((p) => p && Number.isInteger(p.PartNumber) && p.PartNumber > 0 && typeof p.ETag === "string" && p.ETag.length > 0 && p.ETag.length < 200)
          .map((p) => ({ PartNumber: p.PartNumber, ETag: p.ETag }));
        if (clean.length === 0) {
          await fail("incomplete", "Not every part arrived.");
          return;
        }
        await finishMultipart(asset.staging_key, asset.multipart_upload_id, clean);
      }
      // Seal it: from here on only this exact copy is scanned and published.
      const sealed = await sealStaged(asset.staging_key, Number(asset.size_bytes));
      if (!sealed) {
        await fail("incomplete", "The file did not arrive in full.");
        return;
      }
      stagingKey = sealed.key;
      // The sealed copy is recorded together with the fingerprint below, in one write.

      // Inspect leading magic bytes so disguised executables, scripts, or SVG/HTML payloads
      // cannot slip past extension checks by renaming to .txt/.pdf/.jpg.
      // Read the first bytes and the fingerprint together: both only read the same sealed copy.
      const [head, sha256] = await Promise.all([
        readSealedHead(sealed.key, sealed.etag, 512),
        hashSealed(sealed.key, sealed.etag),
      ]);
      const magic = inspectDangerousMagicBytes(head);
      if (!magic.ok) {
        await fail("blocked-type", magic.reason);
        return;
      }
      // Zip, rar, 7z and friends (even renamed). docx, epub, apkg and similar stay welcome.
      if (isRefusedArchiveContent((asset.original_name as string | null) ?? "", head)) {
        await fail("archive", REFUSAL_MESSAGES.archive);
        return;
      }

      // The file's fingerprint (SHA-256) is checked against the hub's block list of banned files
      // (migration 35). It is saved with the file so a Watcher can block it later from the review panel.
      const { data: banned, error: banError } = await svc.from("blocked_file_hashes").select("sha256").eq("sha256", sha256).maybeSingle();
      if (banError) console.error("Could not check the file block list:", banError.message);
      if (banned) {
        await fail("file-blocked", "This file is on the hub's block list, so it cannot be uploaded.");
        return;
      }
      // One write: the sealed copy, its fingerprint, and "waiting for the scan".
      const { error: hashError } = await svc
        .from("file_assets")
        .update({ staging_key: sealed.key, staged_etag: sealed.etag, sha256, scan_status: "pending", multipart_upload_id: null })
        .eq("id", asset.id);
      if (hashError) {
        // The sealed copy was not recorded, so the file is not safe to scan or publish.
        // Fail it the same way as before: mark it failed and refund the upload allowance.
        // The original staging copy stays out of the clean-up list, and fail() removes
        // both copies. Removing the unused sealed copy is best effort only.
        console.error("Could not save the sealed file:", hashError.message);
        try {
          await deleteStaged(sealed.key);
        } catch (e) {
          console.error("Could not remove the unused sealed copy:", e instanceof Error ? e.message : e);
        }
        await fail("failed", "Could not finish the upload.");
        return;
      }
      // Only now is the sealed copy safely recorded, so the original can be removed later.
      sealedOriginals.push(asset.staging_key as string);
      toScan.push(asset.id);
      results.push({ assetId, status: "pending" });
    } catch (err) {
      console.error("Could not finish the upload:", err instanceof Error ? err.message : err);
      await fail("failed", "Could not finish the upload.");
    }
  };

  {
    let nextWanted = 0;
    const worker = async () => {
      for (;;) {
        const i = nextWanted++;
        if (i >= wanted.length) return;
        await checkOne(wanted[i], perFile[i]);
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, wanted.length) }, () => worker()));
  }
  for (const own of perFile) {
    results.push(...own.results);
    toScan.push(...own.toScan);
    sealedOriginals.push(...own.sealedOriginals);
  }

  if (toScan.length > 0) {
    // Upload finished: publish the post and consume any one-time size allowance now.
    await svc.from("file_posts").update({ upload_status: "ready", uses_one_time_lift: false }).eq("id", postId);
    if (post.uses_one_time_lift) {
      await svc.rpc("consume_one_time_max", { p_user: user.id });
    }
    if (body?.replaceMeta?.note && body.replaceMeta.note.trim()) {
      const updateNote = body.replaceMeta.note.trim().slice(0, 2000);
      const noteSafety = checkLinkSafety(updateNote);
      if (!noteSafety.ok) {
        const msg =
          noteSafety.reason === "https_required"
            ? "Only https:// links are allowed here. Please change http:// to https://."
            : noteSafety.reason === "shortener_blocked"
              ? "Shortened links are not allowed here. Please paste the full https:// link."
              : "Redirect links are not allowed here. Please paste the direct https:// destination link.";
        return NextResponse.json({ error: msg, code: noteSafety.reason }, { status: 400 });
      }
      const { data: blockedNote } = await svc.rpc("blocked_link_check", { p_text: updateNote });
      if (blockedNote) {
        return NextResponse.json({ error: "This contains a link that is on the hub's block list, so it cannot be posted.", code: "blocked-link" }, { status: 400 });
      }
      const { error: updateNoteErr } = await svc.from("file_post_updates").insert({
        file_post_id: postId,
        author_id: user.id,
        note: body.replaceMeta.note.trim().slice(0, 2000),
        version: body.replaceMeta.version ? String(body.replaceMeta.version).trim().slice(0, 60) : null,
        update_date: body.replaceMeta.updateDate && /^\d{4}-\d{2}-\d{2}$/.test(body.replaceMeta.updateDate) ? body.replaceMeta.updateDate : null,
        old_file_name: body.replaceMeta.oldFileName ? String(body.replaceMeta.oldFileName).slice(0, 200) : null,
        new_file_name: body.replaceMeta.newFileName ? String(body.replaceMeta.newFileName).slice(0, 200) : null,
      });
      if (updateNoteErr) {
        return NextResponse.json({ error: updateNoteErr.message || "Could not save update note." }, { status: 400 });
      }
    }
  } else if (post.upload_status === "uploading") {
    // All file uploads failed: if there are no clean link assets either, delete the orphan post.
    const { count: cleanLinks } = await svc
      .from("file_assets")
      .select("id", { count: "exact", head: true })
      .eq("file_post_id", postId)
      .eq("is_link", true)
      .eq("scan_status", "clean");
    if ((cleanLinks ?? 0) > 0) {
      await svc.from("file_posts").update({ upload_status: "ready", uses_one_time_lift: false }).eq("id", postId);
    } else {
      await svc.from("file_posts").delete().eq("id", postId);
    }
  }

  // The scan and the clean-up of the original staging copies run after the answer
  // is sent, so the member is not kept waiting.
  after(async () => {
    await Promise.all([
      ...sealedOriginals.map((key) => deleteStaged(key)),
      ...toScan.map((id) => runScan(id).catch((e) => console.error("Scan failed to run:", e instanceof Error ? e.message : e))),
    ]);
  });
  return NextResponse.json({ postId, results });
}
