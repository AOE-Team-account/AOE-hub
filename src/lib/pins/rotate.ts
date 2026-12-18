// Top pinned box (Dec 18, 2026): at most 3 pinned posts at once. When more are pinned, the 3 shown
// change every 4 hours, so every pinned post takes a turn. The choice depends only on the time
// bucket, so everyone sees the same 3 during those 4 hours.

export const PINNED_SHOWN = 3;
const BUCKET_MS = 4 * 60 * 60 * 1000;

export function rotatePinned<T>(items: T[], now: number = Date.now(), shown: number = PINNED_SHOWN): T[] {
  if (items.length <= shown) return items;
  const bucket = Math.floor(now / BUCKET_MS);
  const start = (bucket * shown) % items.length;
  return Array.from({ length: shown }, (_, i) => items[(start + i) % items.length]);
}
