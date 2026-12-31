import { cleanLicence, DEFAULT_LICENCE } from "@/lib/files/licences";
import { randomUUID } from "node:crypto";
import { NextResponse, after } from "next/server";
import { pretranslateItem } from "@/lib/translate/pretranslate";
import { createClient } from "@/lib/supabase/server";
import { friendlyWriteError } from "@/lib/errors";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { backendReady, chooseStorageBackend, routeFile, REFUSAL_MESSAGES } from "@/lib/storage/router";
import { hasB2Room } from "@/lib/storage/watch";
import { gateLink, linkColumns, refusalResponse, releaseUnusedSites, type GatedLink } from "@/lib/links/gate";
import { isStagingConfigured, isScannerConfigured } from "@/lib/storage/config";
import { PART_SIZE_BYTES, SINGLE_PUT_MAX_BYTES, presignPart, presignSinglePut, startMultipart } from "@/lib/storage/staging";
import { isBlockedFileName, safeFileName, uploadLimitsFrom } from "@/lib/upload-rules";
import { prepareHtml } from "@/lib/html/sanitize";
import { refuseCrossSite } from "@/lib/origin-guard";

export const runtime = "nodejs";

// Step 1 of an upload. The browser describes what it wants to send; this checks
// everything (who, how big, what kind, daily allowance, links), creates the
// post, and hands back short-lived private addresses to send each file to. The
// file itself never passes through this server.

const MAX_FILES = 20;

interface FileSpec { name: string; size: number; type: string }
interface InstructionSingle { mode: "single"; url: string }
interface InstructionMultipart { mode: "multipart"; partSize: number; urls: string[] }

export async function POST(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "You must be signed in to upload." }, { status: 401 });
  if (!isStagingConfigured || !isScannerConfigured) {
    return NextResponse.json({ error: "Uploads are not available right now.", code: "unavailable" }, { status: 503 });
  }

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Missing required fields." }, { status: 400 });
  }
  const str = (k: string) => (typeof body[k] === "string" ? (body[k] as string).trim() : "");
  const title = str("title");
  // The formatting editor sends HTML (Dec 17, 2026): cleaned here, its plain text is the description.
  const descriptionPrepared = typeof body.descriptionHtml === "string" && body.descriptionHtml ? prepareHtml(body.descriptionHtml, 10000) : null;
  if (typeof body.descriptionHtml === "string" && body.descriptionHtml && !descriptionPrepared) return NextResponse.json({ error: "The description must be 1 to 10000 characters." }, { status: 400 });
  const description = descriptionPrepared ? descriptionPrepared.text : str("description");
  const section = str("section");
  const mediaType = str("mediaType");
  const authorship = str("authorship");
  const remixOfPostId = str("remixOfPostId") || null;
  const madeWithAi = body.madeWithAi === true;
  const aoeCurriculum = body.aoeCurriculum === true;
  const licence = cleanLicence(body.licence) ?? DEFAULT_LICENCE;
  const labels = Array.isArray(body.labels) ? (body.labels as unknown[]).map((l) => (typeof l === "string" ? l.slice(0, 120) : "")) : [];
  const specs: FileSpec[] = (Array.isArray(body.files) ? (body.files as unknown[]) : []).slice(0, MAX_FILES + 1).map((f) => {
    const o = (f ?? {}) as Record<string, unknown>;
    return { name: typeof o.name === "string" ? o.name : "", size: Number(o.size), type: typeof o.type === "string" ? o.type.slice(0, 120) : "" };
  });
  const rawLinks = Array.isArray(body.links) ? (body.links as { label?: unknown; url?: unknown }[]).slice(0, 20) : [];

  if (!title || !description || !section || !mediaType || !authorship || (specs.length === 0 && rawLinks.length === 0)) {
    return NextResponse.json({ error: "Missing required fields." }, { status: 400 });
  }
  if (specs.length > MAX_FILES) return NextResponse.json({ error: `At most ${MAX_FILES} files at a time.` }, { status: 400 });
  for (const f of specs) {
    if (!f.name || !Number.isInteger(f.size) || f.size <= 0) return NextResponse.json({ error: "Missing required fields." }, { status: 400 });
  }

  const svc = createServiceRoleClient();

  // The AOE Curriculum switch belongs to the unlocked Creator alone.
  if (aoeCurriculum) {
    const { data: status } = await supabase.rpc("creator_status");
    if (!status?.is_creator || !status.unlocked) {
      return NextResponse.json({ error: "Unlock the Creator panel first to use the AOE Curriculum switch.", code: "curriculum-locked" }, { status: 403 });
    }
  }
  const curriculum = aoeCurriculum && specs.length > 0;

  // With no links, the block-list check only needs the title and description, so it
  // runs side by side with the size checks instead of after them.
  const earlyBlockCheck = rawLinks.length === 0
    ? svc.rpc("blocked_link_check", { p_text: [title, description].join(" ") })
    : null;

  // What kind of file, how big, and where it will live (one shared rule: storage/router).
  const { data: maxInfo } = await svc.rpc("get_upload_max_file", { p_user: user.id });
  const { normalMax, effectiveMax, unlimited } = uploadLimitsFrom(maxInfo as { normal?: number; once?: number | null; unlimited?: boolean } | null);
  let usesLift = false;
  let liftedBytes = 0;
  let b2Bytes = 0;
  for (const f of specs) {
    const route = routeFile({ sizeBytes: f.size, mediaType, section, fileName: f.name, mimeType: f.type, aoeCurriculum: curriculum, maxBytes: effectiveMax });
    if (!route.ok) return NextResponse.json({ error: route.message, code: route.code, name: f.name, max: route.max }, { status: route.status });
    if (isBlockedFileName(f.name)) return NextResponse.json({ error: "This type of file cannot be uploaded here.", code: "blocked-type", name: f.name }, { status: 400 });
    if (!backendReady(route.backend)) return NextResponse.json({ error: REFUSAL_MESSAGES.unavailable, code: "unavailable" }, { status: 503 });
    if (route.backend === "b2") b2Bytes += f.size;
    if (!unlimited && f.size > normalMax) { usesLift = true; liftedBytes += f.size; }
  }
  if (!(await hasB2Room(b2Bytes))) return NextResponse.json({ error: REFUSAL_MESSAGES.storageFull, code: "storage-full" }, { status: 507 });

  // Link-outs: a trusted site, or the member's own website after the automatic checks.
  const links: (GatedLink & { label: string })[] = [];
  if (rawLinks.length > 0) {
    const { data: hostRows } = await svc.from("approved_link_hosts").select("host").eq("active", true);
    const approved = ((hostRows ?? []) as { host: string }[]).map((h) => h.host);
    for (const l of rawLinks) {
      const label = typeof l?.label === "string" ? l.label.trim().slice(0, 120) : "";
      const gated = await gateLink(svc, user.id, typeof l?.url === "string" ? l.url.trim() : "", approved);
      if (!gated.ok) {
        await releaseUnusedSites(svc, links);
        const r = refusalResponse(gated);
        return NextResponse.json(r.body, r.init);
      }
      links.push({ ...gated, label: label || gated.host });
    }
  }

  const { data: blockedLink, error: blockCheckError } = earlyBlockCheck
    ? await earlyBlockCheck
    : await svc.rpc("blocked_link_check", {
        p_text: [title, description, ...links.map((l) => l.url)].join(" "),
      });
  if (blockCheckError) console.error("Could not check the link block list:", blockCheckError.message);
  if (blockedLink) {
    await releaseUnusedSites(svc, links);
    return NextResponse.json({ error: "A link here is on the hub's block list.", code: "link-blocked" }, { status: 400 });
  }

  // The daily allowance. A file that uses the one-time lift is outside the daily size limit.
  const totalBytes = specs.reduce((n, f) => n + f.size, 0) - liftedBytes;
  const allowance = await svc.rpc("take_upload_allowance", { p_user: user.id, p_files: specs.length + links.length, p_bytes: totalBytes });
  if (allowance.error) {
    console.error("Upload allowance check failed:", allowance.error.message);
    return NextResponse.json({ error: "Could not check your upload allowance. Please try again." }, { status: 500 });
  }
  const allow = allowance.data as { ok: boolean; files_left: number | null; bytes_left: number | null };
  if (!allow.ok) {
    return NextResponse.json({ error: "Daily upload limit reached.", code: "daily-limit", filesLeft: allow.files_left, bytesLeft: allow.bytes_left }, { status: 429 });
  }
  const refund = async (files: number, bytes: number) => {
    await svc.rpc("refund_upload_allowance", { p_user: user.id, p_files: files, p_bytes: bytes });
  };

  // Created by the server (AOE-SEC-05): members cannot insert file posts directly any more.
  const { data: post, error: postError } = await svc
    .rpc("create_file_post", {
      p_author: user.id, p_title: title, p_description: description, p_section: section, p_media_type: mediaType,
      p_authorship: authorship, p_remix_of: remixOfPostId, p_made_with_ai: madeWithAi, p_licence: licence,
      p_upload_status: specs.length > 0 ? "uploading" : "ready", p_uses_one_time_lift: usesLift,
    })
    .single<{ id: string }>();
  if (postError || !post) {
    await refund(specs.length + links.length, totalBytes);
    return NextResponse.json({ error: postError ? friendlyWriteError(postError) : "Could not create the post." }, { status: 500 });
  }
  if (curriculum) {
    // Set with the Creator's own session, so the database checks the unlocked Creator itself.
    const { error: flagError } = await supabase.rpc("set_aoe_curriculum", { p_post: post.id, p_on: true });
    if (flagError) {
      await svc.from("file_posts").delete().eq("id", post.id);
      await refund(specs.length + links.length, totalBytes);
      return NextResponse.json({ error: "Unlock the Creator panel first to use the AOE Curriculum switch.", code: "curriculum-locked" }, { status: 403 });
    }
  }
  // Only the server writes formatting (migration 55). The plain description is already saved.
  // It is saved side by side with preparing the files, and checked before the answer.
  const htmlSave = descriptionPrepared
    ? svc.from("file_posts").update({ description_html: descriptionPrepared.html, description_format: "html" }).eq("id", post.id)
    : null;

  const files: { assetId: string; label: string; size: number; type: string; upload: InstructionSingle | InstructionMultipart }[] = [];
  try {
    // Prepare the files side by side (each has its own id and staging key), keeping their order.
    const prepared = await Promise.allSettled(specs.map(async (spec, i) => {
      type Prepared = { assetId: string; label: string; size: number; type: string; upload: InstructionSingle | InstructionMultipart };
      const assetId = randomUUID();
      const cleanName = safeFileName(spec.name);
      const contentType = spec.type || "application/octet-stream";
      const stagingKey = `${post.id}/${assetId}`;
      const finalKey = `${post.id}/${randomUUID()}-${cleanName}`;
      const backend = chooseStorageBackend({ sizeBytes: spec.size, mediaType, section, fileName: cleanName, mimeType: spec.type, aoeCurriculum: curriculum, maxBytes: effectiveMax });
      const multipart = spec.size > SINGLE_PUT_MAX_BYTES;
      const uploadId = multipart ? await startMultipart(stagingKey, contentType) : null;

      let assetError: { message: string } | null = null;
      for (let attempt = 0; attempt < 4; attempt++) {
        const res = await svc.from("file_assets").insert({
          id: assetId,
          file_post_id: post.id,
          label: labels[i] || cleanName,
          original_name: cleanName,
          mime_type: contentType,
          size_bytes: spec.size,
          scan_status: "uploading",
          staging_key: stagingKey,
          final_key: finalKey,
          final_backend: backend,
          multipart_upload_id: uploadId,
        });
        assetError = res.error;
        if (!assetError || !/fetch failed|ECONNRESET|timeout/i.test(assetError.message)) break;
        await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
      }
      if (assetError) throw new Error(assetError.message);

      if (multipart && uploadId) {
        const count = Math.ceil(spec.size / PART_SIZE_BYTES);
        const urls = await Promise.all(Array.from({ length: count }, (_, n) => presignPart(stagingKey, uploadId, n + 1)));
        return { assetId, label: labels[i] || cleanName, size: spec.size, type: contentType, upload: { mode: "multipart", partSize: PART_SIZE_BYTES, urls } } as Prepared;
      }
      return { assetId, label: labels[i] || cleanName, size: spec.size, type: contentType, upload: { mode: "single", url: await presignSinglePut(stagingKey, contentType) } } as Prepared;
    }));
    // Wait for every file before cleaning up, so a late insert isn't left behind by the post delete.
    const failedPrep = prepared.find((r) => r.status === "rejected");
    if (failedPrep && failedPrep.status === "rejected") throw failedPrep.reason;
    for (const r of prepared) if (r.status === "fulfilled") files.push(r.value);
  } catch (err) {
    console.error("Could not prepare the upload:", err instanceof Error ? err.message : err);
    await svc.from("file_posts").delete().eq("id", post.id);
    await refund(specs.length + links.length, totalBytes);
    return NextResponse.json({ error: "Could not start the upload. Please try again." }, { status: 500 });
  }

  // Links have nothing to store or scan: record them as they are.
  let linkFailures = 0;
  for (const link of links) {
    const { error: linkError } = await svc.from("file_assets").insert({
      file_post_id: post.id, label: link.label, is_link: true, link_url: link.url, link_host: link.host, scan_status: "clean",
      ...linkColumns(link),
    });
    if (linkError) { console.error("Failed to record link:", linkError); linkFailures++; }
  }
  if (linkFailures > 0) {
    await refund(linkFailures, 0);
    await releaseUnusedSites(svc, links);
    if (specs.length === 0 && linkFailures === links.length) {
      await svc.from("file_posts").delete().eq("id", post.id);
      return NextResponse.json({ error: "We couldn't save that link. Could you try again?", code: "link-invalid" }, { status: 400 });
    }
  }

  if (htmlSave) {
    const { error: htmlError } = await htmlSave;
    if (htmlError) console.error("Saving the description formatting failed:", htmlError.message);
  }

  // One-time extra size allowance is consumed on /api/upload/complete so a dropped upload never wastes it.
  if (specs.length === 0) {
    after(() =>
      pretranslateItem({
        type: "file",
        id: post.id,
        fields: [
          ...(title ? [{ field: "title", text: title }] : []),
          ...(description ? [{ field: "description", text: description }] : []),
        ],
      }).catch((err) => console.error("Link-post pretranslation failed:", err instanceof Error ? err.message : err)),
    );
  }
  return NextResponse.json({ postId: post.id, files, linksPending: links.filter((l) => l.pending).length });
}
