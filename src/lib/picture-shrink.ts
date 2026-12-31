import { MEDIA_LIMITS } from "./media";

// Pictures chosen as previews are shrunk in the browser BEFORE they are sent, so a
// big photo (for example a 48 MB camera JPG) is accepted and resized, as the form
// note promises, instead of being refused or making the upload slow.
// The server still checks and re-compresses every picture (max 1200 px, 1 MB).

/** The largest original picture the browser will try to shrink. */
export const PICTURE_ORIGINAL_MAX_BYTES = 60 * 1024 * 1024;
/** Longest side kept when a picture is shrunk in the browser. */
export const PICTURE_SHRINK_LONG_SIDE = 4000;
/** Pictures above this size (or longer than the long side) are shrunk before upload. */
export const PICTURE_SHRINK_ABOVE_BYTES = 4 * 1024 * 1024;

export type ShrinkPlan =
  | { action: "keep" }
  | { action: "shrink"; width: number; height: number }
  | { action: "refuse" };

/** Decide what to do with a chosen picture, from its size and pixel dimensions. */
export function planPictureShrink(bytes: number, width: number, height: number, type = ""): ShrinkPlan {
  if (bytes > PICTURE_ORIGINAL_MAX_BYTES) return { action: "refuse" };
  // Animated GIFs would lose their animation on a canvas, so leave small ones alone.
  if (type === "image/gif" && bytes <= MEDIA_LIMITS.imageInputBytes) return { action: "keep" };
  const long = Math.max(width, height);
  if (bytes <= PICTURE_SHRINK_ABOVE_BYTES && long <= PICTURE_SHRINK_LONG_SIDE && bytes <= MEDIA_LIMITS.imageInputBytes) return { action: "keep" };
  if (!(width > 0 && height > 0)) return bytes <= MEDIA_LIMITS.imageInputBytes ? { action: "keep" } : { action: "refuse" };
  const scale = Math.min(1, PICTURE_SHRINK_LONG_SIDE / long);
  return { action: "shrink", width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export class PictureTooBigError extends Error {
  constructor() {
    super("picture-too-big");
  }
}

function canvasBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), type, quality));
}

/**
 * Returns the picture to upload: the original when it is already small enough,
 * or a shrunk JPEG/WebP copy. Throws PictureTooBigError above 60 MB.
 * If the browser cannot decode the picture, the original is returned when the
 * server would accept its size; otherwise PictureTooBigError.
 */
export async function shrinkPictureForUpload(file: File): Promise<File> {
  if (file.size > PICTURE_ORIGINAL_MAX_BYTES) throw new PictureTooBigError();
  if (typeof createImageBitmap !== "function" || typeof document === "undefined") {
    if (file.size > MEDIA_LIMITS.imageInputBytes) throw new PictureTooBigError();
    return file;
  }
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    if (file.size > MEDIA_LIMITS.imageInputBytes) throw new PictureTooBigError();
    return file;
  }
  try {
    const plan = planPictureShrink(file.size, bitmap.width, bitmap.height, file.type);
    if (plan.action === "refuse") throw new PictureTooBigError();
    if (plan.action === "keep") return file;
    const canvas = document.createElement("canvas");
    canvas.width = plan.width;
    canvas.height = plan.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      if (file.size > MEDIA_LIMITS.imageInputBytes) throw new PictureTooBigError();
      return file;
    }
    // JPEG has no transparency: paint white first so transparent PNG areas don't turn black.
    const keepAlpha = file.type === "image/png" || file.type === "image/webp";
    if (!keepAlpha) {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    ctx.drawImage(bitmap, 0, 0, plan.width, plan.height);
    let blob = keepAlpha ? await canvasBlob(canvas, "image/webp", 0.9) : null;
    let ext = "webp";
    if (!blob || blob.type !== "image/webp") {
      if (keepAlpha) {
        ctx.save();
        ctx.globalCompositeOperation = "destination-over";
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.restore();
      }
      blob = await canvasBlob(canvas, "image/jpeg", 0.88);
      ext = "jpg";
    }
    if (!blob) {
      if (file.size > MEDIA_LIMITS.imageInputBytes) throw new PictureTooBigError();
      return file;
    }
    // Still above the server's input limit (very unusual): try a smaller JPEG.
    if (blob.size > MEDIA_LIMITS.imageInputBytes) {
      blob = (await canvasBlob(canvas, "image/jpeg", 0.8)) ?? blob;
      ext = "jpg";
    }
    if (blob.size > MEDIA_LIMITS.imageInputBytes) throw new PictureTooBigError();
    const base = file.name.replace(/\.[^.]+$/, "") || "picture";
    return new File([blob], `${base}.${ext}`, { type: blob.type || (ext === "jpg" ? "image/jpeg" : "image/webp"), lastModified: file.lastModified });
  } finally {
    bitmap.close?.();
  }
}
