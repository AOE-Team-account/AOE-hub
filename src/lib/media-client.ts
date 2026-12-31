"use client";

import type { MediaPlacement, SelectedImage } from "@/lib/media";

const UPLOAD_BUDGET_MS = 60_000;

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
    // One time budget per picture, shared by the first try, the pause and the retry.
    const started = Date.now();
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => {
        resolve("timeout");
        controller.abort();
      }, UPLOAD_BUDGET_MS);
    });
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        if (controller.signal.aborted || Date.now() - started >= UPLOAD_BUDGET_MS) return false;
        const form = new FormData();
        form.set("ownerType", ownerType);
        form.set("ownerId", ownerId);
        form.set("placement", placement);
        form.set("file", file);
        try {
          const res = await Promise.race([
            fetch("/api/media", {
              method: "POST",
              body: form,
              signal: controller.signal,
            }),
            timedOut,
          ]);
          if (res === "timeout") return false;
          if (res.ok) return true;
          // Do not retry 4xx client errors (too big, invalid image, daily limit, etc.).
          if (res.status >= 400 && res.status < 500) return false;
        } catch {
          // A timeout ends this upload; a transient network error may retry within the budget.
          if (controller.signal.aborted) return false;
        }
        if (attempt === 1) return false;
        const retryDelay = 800;
        if (UPLOAD_BUDGET_MS - (Date.now() - started) <= retryDelay) return false;
        let pause: ReturnType<typeof setTimeout> | undefined;
        try {
          const paused = await Promise.race([
            new Promise<"paused">((resolve) => {
              pause = setTimeout(() => resolve("paused"), retryDelay);
            }),
            timedOut,
          ]);
          if (paused === "timeout") return false;
        } finally {
          clearTimeout(pause);
        }
      }
      return false;
    } finally {
      clearTimeout(timer);
    }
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
