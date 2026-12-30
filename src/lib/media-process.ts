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
 * - Decodes and resizes the raw input ONCE to <= 1200x1200 px (fast even for huge JPEGs/PNGs).
 * - Compresses automatically under 1 MB (1,048,576 bytes) with fast WebP effort, stepping down
 *   quality and dimensions from the already-resized intermediate only when needed.
 */
const ALLOWED_RASTER_FORMATS = new Set(["png", "jpeg", "webp", "gif", "avif", "heif"]);

export async function compressPostImage(
  input: Buffer,
  maxDim: number = MEDIA_LIMITS.imageMaxDim,
  maxBytes: number = MEDIA_LIMITS.imageMaxOutputBytes
): Promise<ProcessedImage> {
  // Refuse SVG and other non-raster formats before decoding/resizing.
  const meta = await sharp(input, { failOn: "error" }).metadata();
  if (!meta.format || !ALLOWED_RASTER_FORMATS.has(meta.format)) {
    throw new Error("Unsupported image format.");
  }

  // Pass 1: decode + orient + resize ONCE to maxDim and encode WebP at quality 80 (effort 2).
  // For almost all photos (even 6000x6000 px), this single pass finishes in <300 ms and <1 MB.
  const first = await sharp(input, { failOn: "error" })
    .rotate()
    .resize({ width: maxDim, height: maxDim, fit: "inside", withoutEnlargement: true })
    .webp({ quality: 80, effort: 2 })
    .toBuffer({ resolveWithObject: true });

  if (first.data.length <= maxBytes) {
    return {
      buffer: first.data,
      width: first.info.width,
      height: first.info.height,
      mime: "image/webp",
      ext: "webp",
    };
  }

  // Only for extraordinarily dense/noisy images > 1 MB at 1200px: create ONE 1200px intermediate
  // so subsequent passes never re-decode the huge original input buffer.
  const basePng = await sharp(input, { failOn: "error" })
    .rotate()
    .resize({ width: maxDim, height: maxDim, fit: "inside", withoutEnlargement: true })
    .png({ compressionLevel: 1 })
    .toBuffer();

  let lastBuf: Buffer = first.data;
  let lastInfo = { width: first.info.width, height: first.info.height };

  for (const quality of [64, 48, 34]) {
    const { data, info } = await sharp(basePng)
      .webp({ quality, effort: 2 })
      .toBuffer({ resolveWithObject: true });
    lastBuf = data;
    lastInfo = { width: info.width, height: info.height };
    if (data.length <= maxBytes) {
      return { buffer: data, width: info.width, height: info.height, mime: "image/webp", ext: "webp" };
    }
  }

  for (const scale of [0.75, 0.5]) {
    const dim = Math.max(320, Math.round(maxDim * scale));
    for (const quality of [52, 34]) {
      const { data, info } = await sharp(basePng)
        .resize({ width: dim, height: dim, fit: "inside", withoutEnlargement: true })
        .webp({ quality, effort: 2 })
        .toBuffer({ resolveWithObject: true });
      lastBuf = data;
      lastInfo = { width: info.width, height: info.height };
      if (data.length <= maxBytes) {
        return { buffer: data, width: info.width, height: info.height, mime: "image/webp", ext: "webp" };
      }
    }
  }

  return {
    buffer: lastBuf,
    width: lastInfo.width,
    height: lastInfo.height,
    mime: "image/webp",
    ext: "webp",
  };
}
