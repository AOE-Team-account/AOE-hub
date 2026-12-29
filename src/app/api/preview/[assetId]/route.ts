import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { getDownloadUrl } from "@/lib/storage/router";
import { rateLimitedShared } from "@/lib/ai/server/rate-limit";
import { PREVIEW_MAX_BYTES, PREVIEW_MAX_CHARS, docxToMarks, previewKindFor, txtToText } from "@/lib/files/preview";
import { extractPdfText } from "@/lib/ai/server/document-extract";

export const runtime = "nodejs";

// A read-only preview of an uploaded .txt, .docx or .pdf file (signed-in members,
// clean files only, the same rules as a download). The answer is plain text with
// RichText's formatting marks, never the file's own HTML or scripts.
export async function GET(_request: Request, { params }: { params: Promise<{ assetId: string }> }) {
  const { assetId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(assetId)) return NextResponse.json({ error: "Bad request." }, { status: 400 });
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  if (await rateLimitedShared(`preview:${user.id}`, 60, 60 * 60_000)) return NextResponse.json({ error: "Too many previews this hour." }, { status: 429 });

  const { data: visible } = await supabase.from("file_assets").select("id, scan_status").eq("id", assetId).maybeSingle();
  if (!visible || visible.scan_status !== "clean") return NextResponse.json({ error: "Not available." }, { status: 404 });
  const { data: asset } = await createServiceRoleClient()
    .from("file_assets")
    .select("file_post_id, storage_path, storage_backend, original_name, label, mime_type, size_bytes")
    .eq("id", visible.id)
    .maybeSingle();
  if (!asset?.storage_path || !asset.storage_backend) return NextResponse.json({ error: "Not available." }, { status: 404 });
  const kind = previewKindFor(String(asset.original_name || asset.label || ""), String(asset.mime_type || ""));
  if (!kind) return NextResponse.json({ error: "No preview for this kind of file.", code: "unsupported" }, { status: 415 });
  if (typeof asset.size_bytes === "number" && asset.size_bytes > PREVIEW_MAX_BYTES) return NextResponse.json({ error: "Too big to preview.", code: "too-big" }, { status: 413 });

  try {
    const { data: post } = await createServiceRoleClient().from("file_posts").select("aoe_curriculum").eq("id", asset.file_post_id).maybeSingle();
    const url = await getDownloadUrl(asset.storage_backend as string, asset.storage_path, undefined, { aoeCurriculum: post?.aoe_curriculum === true });
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok || !res.body) throw new Error(`storage answered ${res.status}`);
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > PREVIEW_MAX_BYTES) { await reader.cancel(); return NextResponse.json({ error: "Too big to preview.", code: "too-big" }, { status: 413 }); }
      chunks.push(value);
    }
    const buf = Buffer.concat(chunks);
    const text = kind === "txt" ? txtToText(buf) : kind === "docx" ? await docxToMarks(buf) : (await extractPdfText(buf)).slice(0, PREVIEW_MAX_CHARS);
    return NextResponse.json({ kind, text }, { headers: { "cache-control": "private, max-age=300" } });
  } catch (e) {
    console.error("Preview failed:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Could not make a preview.", code: "failed" }, { status: 500 });
  }
}
