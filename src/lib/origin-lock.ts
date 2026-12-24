import { createHash, timingSafeEqual } from "node:crypto";

// Cloudflare origin lock (Step 1): only requests that came through Cloudflare
// may reach the hub. Cloudflare adds a secret header (a Transform Rule) and
// the hub checks it here, in src/proxy.ts, before anything else runs.
//
// The lock is OFF while ORIGIN_LOCK_SECRET is unset or empty, so shipping this
// code can never lock anyone out. Turn it on only AFTER the Cloudflare rule is
// in place (see .env.example for the safe order).

/** The header Cloudflare adds to every request it passes on to the hub. */
export const ORIGIN_LOCK_HEADER = "x-aoe-origin-secret";

/**
 * True when the request may pass: always when no secret is set (lock off);
 * otherwise only when the header holds exactly the expected secret.
 * The comparison takes the same time whatever the lengths, because both
 * sides are hashed first (same idea as bearerMatches in server-secrets.ts).
 */
export function isOriginLockAllowed(
  headers: Headers,
  expectedSecret: string = process.env.ORIGIN_LOCK_SECRET?.trim() ?? "",
): boolean {
  const expected = expectedSecret.trim();
  if (!expected) return true;
  const got = headers.get(ORIGIN_LOCK_HEADER);
  if (got === null) return false;
  const want = createHash("sha256").update(expected).digest();
  const have = createHash("sha256").update(got).digest();
  return timingSafeEqual(want, have);
}
