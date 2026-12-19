import sharp from "sharp";
import { MEDIA_LIMITS } from "./media";

export interface ProcessedImage {
  buffer: Buffer;
  width: number;
  height: number;
  mime: "image/webp";
  ext: "webp";
}

/**
 * Re-encodes any uploaded post/file-description image safely (strips EXIF, fixes orientation):
 * - Preserves aspect ratio (any shape: horizontal, vertical, square, circle — never flattens/stretches).
 * - Shrinks proportionally to fit inside 1200x1200 px if larger (without enlarging smaller images).
 * - Compresses automatically under 1 MB (1,048,576 bytes), stepping down quality and, if still
 *   needed for extremely dense images, stepping down max dimensions proportionally.
 */
export async function compressPostImage(
  input: Buffer,
  maxDim: number = MEDIA_LIMITS.imageMaxDim,
  maxBytes: number = MEDIA_LIMITS.imageMaxOutputBytes
): Promise<ProcessedImage> {
  const qualities = [82, 72, 60, 48, 36, 26];
  const dims = [maxDim, Math.round(maxDim * 0.82), Math.round(maxDim * 0.65), Math.round(maxDim * 0.5)];

  let lastBuf: Buffer | null = null;
  let lastInfo = { width: 0, height: 0 };

  for (const dim of dims) {
    for (const quality of qualities) {
      const { data, info } = await sharp(input, { failOn: "error" })
        .rotate()
        .resize({ width: dim, height: dim, fit: "inside", withoutEnlargement: true })
        .webp({ quality })
        .toBuffer({ resolveWithObject: true });
      lastBuf = data;
      lastInfo = { width: info.width, height: info.height };
      if (data.length <= maxBytes) {
        return { buffer: data, width: info.width, height: info.height, mime: "image/webp", ext: "webp" };
      }
    }
  }

  return {
    buffer: lastBuf!,
    width: lastInfo.width,
    height: lastInfo.height,
    mime: "image/webp",
    ext: "webp",
  };
}
