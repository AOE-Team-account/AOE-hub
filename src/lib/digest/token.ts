import { createHmac, timingSafeEqual } from "node:crypto";

// Signed links for the weekly email: "u" = the member's own unsubscribe, "p" = a parent or guardian
// switching the emails off for the account. A link holds only the purpose and the account id plus a
// signature (HMAC-SHA256) made with a key only the server knows, so nobody can make or change one.
// Nothing is stored for it, and it keeps working (switching OFF is always allowed). The caller passes
// the key (the hub's signingKey("aoehub-weekly-digest")) so this file stays pure and testable.
// "a" = an Answerer stopping the daily new-questions email (migration 45).
export type DigestTokenPurpose = "u" | "p" | "a";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const sign = (key: Uint8Array, purpose: string, userId: string) => createHmac("sha256", key).update(`${purpose}.${userId}`).digest("base64url");

export function makeDigestToken(key: Uint8Array, purpose: DigestTokenPurpose, userId: string): string {
  return `${purpose}.${userId}.${sign(key, purpose, userId)}`;
}

export function checkDigestToken(key: Uint8Array, token: unknown): { purpose: DigestTokenPurpose; userId: string } | null {
  if (typeof token !== "string" || token.length > 200) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [purpose, userId, sig] = parts;
  if ((purpose !== "u" && purpose !== "p" && purpose !== "a") || !UUID.test(userId)) return null;
  const want = Buffer.from(sign(key, purpose, userId));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  return { purpose, userId };
}
