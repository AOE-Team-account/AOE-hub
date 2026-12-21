import type { MediaPlacement } from "@/lib/media";

// Right after posting, the new post's pictures are still being virus-checked, so the
// post page cannot show them yet (only "clean" pictures are shown to anyone). To the
// AUTHOR, who just picked these pictures on this device, we show their own local copies
// meanwhile, so the pictures appear at once without a manual reload (Dec 21, 2026).
// Nothing unscanned is ever sent from the server: these are browser-only copies,
// kept in this tab's sessionStorage and removed as soon as the checked pictures show.

export type LocalPreview = { url: string; placement: MediaPlacement };

const key = (postId: string) => "aoe:just-posted-previews:" + postId;
const MAX_AGE_MS = 10 * 60 * 1000;

/** Keeps small local copies (already shrunk to fit) of the author's just-posted pictures. */
export async function rememberJustPostedPreviews(postId: string, images: { file: File; placement: MediaPlacement }[]): Promise<void> {
  if (typeof window === "undefined" || images.length === 0) return;
  try {
    const items: LocalPreview[] = [];
    for (const img of images.slice(0, 4)) {
      const url = await shrinkToDataUrl(img.file);
      if (url) items.push({ url, placement: img.placement });
    }
    if (items.length > 0) sessionStorage.setItem(key(postId), JSON.stringify({ at: Date.now(), items }));
  } catch {
    // Local preview is only a convenience; the checked pictures still appear by themselves.
  }
}

export function readJustPostedPreviews(postId: string): LocalPreview[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = sessionStorage.getItem(key(postId));
    if (!raw) return [];
    const data = JSON.parse(raw) as { at?: number; items?: LocalPreview[] };
    if (!data.at || Date.now() - data.at > MAX_AGE_MS || !Array.isArray(data.items)) return [];
    return data.items.filter((i) => typeof i?.url === "string" && i.url.startsWith("data:image/"));
  } catch {
    return [];
  }
}

export function forgetJustPostedPreviews(postId: string): void {
  if (typeof window === "undefined") return;
  try {
    sessionStorage.removeItem(key(postId));
  } catch {
    /* ignore */
  }
}

async function shrinkToDataUrl(file: File): Promise<string | null> {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 800 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    return canvas.toDataURL("image/webp", 0.7);
  } catch {
    return null;
  }
}
