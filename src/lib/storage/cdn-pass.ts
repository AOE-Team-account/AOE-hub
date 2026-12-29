import { createHmac, timingSafeEqual } from "node:crypto";

// Short-lived download passes for the Cloudflare Worker in workers/download-cdn.
// The Worker checks the very same text (workers/download-cdn/src/core.mjs); a test keeps them in step.
// The pass lives only in the query string, and the Worker never puts it in a cache key.

export const PASS_TTL_SECONDS = 300;
export const CDN_TTL_SECONDS = 7 * 24 * 60 * 60;
export const CDN_CURRICULUM_TTL_SECONDS = 30 * 24 * 60 * 60;

export type CdnBackend = "r2" | "b2";
export type CdnTier = "normal" | "curriculum";

export interface PassInput {
  backend: CdnBackend;
  key: string;
  expires: number; // unix seconds
  tier: CdnTier;
  fileName?: string;
}

const UUID_RE = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const CDN_KEY_RE = new RegExp(`^${UUID_RE}/${UUID_RE}-[^/]{1,300}$`, "i");

/** The Worker serves only keys of this shape; any other stored key keeps using a direct link. */
export function isCdnKey(key: string): boolean {
  return CDN_KEY_RE.test(key) && !key.includes("..");
}

export function cdnTtlFor(tier: CdnTier): number {
  return tier === "curriculum" ? CDN_CURRICULUM_TTL_SECONDS : CDN_TTL_SECONDS;
}

const cleanFileName = (name?: string) => (name ?? "").replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 200);

function signedText(p: PassInput): string {
  return ["aoe-cdn-1", p.backend, p.tier, String(p.expires), p.fileName ?? "", p.key].join("\n");
}

export function signPass(secret: string, p: PassInput): string {
  return createHmac("sha256", secret).update(signedText(p)).digest("base64url");
}

export function verifyPass(secret: string, p: PassInput, sig: string, nowSeconds = Math.floor(Date.now() / 1000)): boolean {
  if (!secret || !Number.isInteger(p.expires) || p.expires <= nowSeconds || p.expires > nowSeconds + 3600) return false;
  const want = Buffer.from(signPass(secret, p));
  const got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got);
}

export function buildCdnUrl(
  baseUrl: string,
  secret: string,
  opts: { backend: CdnBackend; key: string; tier?: CdnTier; fileName?: string; ttlSeconds?: number; nowSeconds?: number }
): string {
  const now = opts.nowSeconds ?? Math.floor(Date.now() / 1000);
  const p: PassInput = {
    backend: opts.backend,
    key: opts.key,
    expires: now + Math.min(opts.ttlSeconds ?? PASS_TTL_SECONDS, 1800),
    tier: opts.tier ?? "normal",
    fileName: cleanFileName(opts.fileName),
  };
  const path = p.key.split("/").map(encodeURIComponent).join("/");
  const q = new URLSearchParams({ exp: String(p.expires), t: p.tier });
  if (p.fileName) q.set("n", p.fileName);
  q.set("sig", signPass(secret, p));
  return `${baseUrl.replace(/\/+$/, "")}/${p.backend}/${path}?${q.toString()}`;
}
