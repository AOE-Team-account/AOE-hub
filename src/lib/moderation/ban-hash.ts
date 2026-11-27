import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

// Policy item 2: a closed account's email is never kept, only a KEYED hash of it
// (HMAC-SHA256 with the server secret BAN_HASH_SECRET, 32+ random characters, set in
// the host's settings and never in the database). Without the secret the hash cannot
// be recomputed from a guessed email, unlike a plain hash. The method name is the hub
// setting ban_email_hash_method (UNDECIDED: Coco/lawyer); a hash made with another
// method or another secret simply never matches, so changing either ends old bans.
export const BAN_HASH_METHODS = ["hmac-sha256-v1"] as const;
export type BanHashMethod = (typeof BAN_HASH_METHODS)[number];

/** Lower-case and trimmed (no provider-specific rewriting such as dropping dots). */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function banHashSecretSet(): boolean {
  return (process.env.BAN_HASH_SECRET ?? "").length >= 32;
}

/** The keyed hash (64 hex characters), or null when the secret or the method is missing. */
export function banHash(email: string, method: string): string | null {
  const secret = process.env.BAN_HASH_SECRET ?? "";
  if (secret.length < 32 || !(BAN_HASH_METHODS as readonly string[]).includes(method)) return null;
  return createHmac("sha256", secret).update(`aoehub-ban-email:${normalizeEmail(email)}`).digest("hex");
}

/** The method chosen in hub_settings (service-role client). */
export async function banHashMethod(svc: SupabaseClient): Promise<string | null> {
  const { data } = await svc.from("hub_settings").select("value").eq("key", "ban_email_hash_method").maybeSingle();
  return typeof data?.value === "string" ? data.value : null;
}

/**
 * Standard Webhooks signature check (used by Supabase Auth hooks). `secret` is the
 * value Supabase shows ("v1,whsec_<base64>"). Rejects anything older than 5 minutes.
 */
export function verifyStandardWebhook(body: string, headers: Headers, secret: string | undefined): boolean {
  if (!secret) return false;
  const id = headers.get("webhook-id");
  const ts = headers.get("webhook-timestamp");
  const sigs = headers.get("webhook-signature");
  if (!id || !ts || !sigs || !/^\d{1,12}$/.test(ts)) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const key = Buffer.from(secret.replace(/^v1,/, "").replace(/^whsec_/, ""), "base64");
  if (key.length < 16) return false;
  const want = createHmac("sha256", key).update(`${id}.${ts}.${body}`).digest();
  return sigs.split(" ").some((part) => {
    const [version, sig] = part.split(",");
    if (version !== "v1" || !sig) return false;
    const got = Buffer.from(sig, "base64");
    return got.length === want.length && timingSafeEqual(got, want);
  });
}
