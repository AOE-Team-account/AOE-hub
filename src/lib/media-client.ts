"use client";

import type { MediaPlacement, SelectedImage } from "@/lib/media";

export type UploadablePreview = File | SelectedImage;

// Sends the chosen preview pictures and videos of a new post, one request each
// (so a failure of one does not lose the others). Retries once on transient errors.
// Returns how many failed.
export async function uploadPreviews(
  ownerType: "file" | "experience",
  ownerId: string,
  items: UploadablePreview[],
  onProgress?: (done: number, total: number) => void
): Promise<number> {
  return (await uploadPreviewsDetailed(ownerType, ownerId, items, onProgress)).failed;
}

/** Like uploadPreviews, but also says which items failed, so only those can be retried. */
export async function uploadPreviewsDetailed(
  ownerType: "file" | "experience",
  ownerId: string,
  items: UploadablePreview[],
  onProgress?: (done: number, total: number) => void
): Promise<{ failed: number; failedItems: UploadablePreview[] }> {
  if (items.length === 0) return { failed: 0, failedItems: [] };
  const failedItems: UploadablePreview[] = [];
  let failed = 0;
  let done = 0;
  onProgress?.(0, items.length);
  let next = 0;
  const concurrency = Math.min(2, items.length);
  const uploadOne = async (file: File, placement: MediaPlacement): Promise<boolean> => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const form = new FormData();
      form.set("ownerType", ownerType);
      form.set("ownerId", ownerId);
      form.set("placement", placement);
      form.set("file", file);
      try {
        const res = await fetch("/api/media", {
          method: "POST",
          body: form,
          signal: typeof AbortSignal !== "undefined" && "timeout" in AbortSignal ? AbortSignal.timeout(60_000) : undefined,
        });
        if (res.ok) return true;
        // Do not retry 4xx client errors (too big, invalid image, daily limit, etc.).
        if (res.status >= 400 && res.status < 500) return false;
      } catch {
        // Transient network error or timeout: retry once.
      }
      if (attempt === 0) await new Promise((r) => setTimeout(r, 800));
    }
    return false;
  };
  const worker = async () => {
    for (;;) {
      const idx = next++;
      if (idx >= items.length) return;
      const item = items[idx];
      const file = item instanceof File ? item : item.file;
      const placement: MediaPlacement = item instanceof File ? "center" : item.placement;
      const ok = await uploadOne(file, placement);
      if (!ok) {
        failed++;
        failedItems.push(item);
      }
      done++;
      onProgress?.(done, items.length);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return { failed, failedItems };
}

/** Reads a video's length in seconds in the browser (Infinity/NaN if it cannot be read). */
export function videoSeconds(file: File): Promise<number> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement("video");
    v.preload = "metadata";
    const done = (n: number) => {
      URL.revokeObjectURL(url);
      resolve(n);
    };
    v.onloadedmetadata = () => done(v.duration);
    v.onerror = () => done(NaN);
    v.src = url;
  });
}
