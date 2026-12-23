import { createHmac, randomBytes } from "node:crypto";

// Privacy-safe per-visitor limit for uncached /api/weather lookups.
// The visitor address is only turned into an HMAC with a random salt made once
// per server process, so the raw address is never stored or logged, and the
// keys cannot be matched across restarts. Memory is bounded.
const salt = randomBytes(32);
export const WEATHER_LIMIT_WINDOW_MS = 60 * 1000;
export const WEATHER_LIMIT_PER_WINDOW = 6;
const MAX_VISITORS = 5000;

const hits = new Map<string, number[]>();

function visitorKey(ip: string): string {
  return createHmac("sha256", salt).update(ip).digest("base64url").slice(0, 22);
}

function prune(now: number) {
  for (const [k, v] of hits) {
    if (v.every((t) => now - t >= WEATHER_LIMIT_WINDOW_MS)) hits.delete(k);
  }
  // Still too many: drop the oldest entries first (Map keeps insertion order).
  while (hits.size > MAX_VISITORS) {
    const oldest = hits.keys().next().value;
    if (oldest === undefined) break;
    hits.delete(oldest);
  }
}

/** Count one uncached lookup for this visitor; true when the visitor is over the limit. */
export function weatherLookupLimited(ip: string, now = Date.now()): boolean {
  const key = visitorKey(ip);
  const recent = (hits.get(key) ?? []).filter((t) => now - t < WEATHER_LIMIT_WINDOW_MS);
  if (recent.length >= WEATHER_LIMIT_PER_WINDOW) {
    hits.set(key, recent);
    return true;
  }
  recent.push(now);
  hits.delete(key);
  hits.set(key, recent);
  if (hits.size > MAX_VISITORS) prune(now);
  return false;
}

/** Test helper: how many visitor keys are held in memory. */
export function weatherLimitSize(): number {
  return hits.size;
}
