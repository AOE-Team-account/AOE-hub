"use client";

import type { MediaPlacement, SelectedImage } from "@/lib/media";

export type UploadablePreview = File | SelectedImage;

// Sends the chosen preview pictures and videos of a new post, one request each
// (so a failure of one does not lose the others). Returns how many failed.
export async function uploadPreviews(
  ownerType: "file" | "experience",
  ownerId: string,
  items: UploadablePreview[],
  onProgress?: (done: number, total: number) => void
): Promise<number> {
  if (items.length === 0) return 0;
  let failed = 0;
  let done = 0;
  onProgress?.(0, items.length);
  let next = 0;
  const concurrency = Math.min(3, items.length);
  const worker = async () => {
    for (;;) {
      const idx = next++;
      if (idx >= items.length) return;
      const item = items[idx];
      const file = item instanceof File ? item : item.file;
      const placement: MediaPlacement = item instanceof File ? "center" : item.placement;
      const form = new FormData();
      form.set("ownerType", ownerType);
      form.set("ownerId", ownerId);
      form.set("placement", placement);
      form.set("file", file);
      try {
        const res = await fetch("/api/media", {
          method: "POST",
          body: form,
          signal: typeof AbortSignal !== "undefined" && "timeout" in AbortSignal ? AbortSignal.timeout(45_000) : undefined,
        });
        if (!res.ok) failed++;
      } catch {
        failed++;
      }
      done++;
      onProgress?.(done, items.length);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return failed;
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
