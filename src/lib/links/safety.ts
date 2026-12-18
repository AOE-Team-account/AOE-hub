// Free, no-API-key link safety helpers:
//   1. Require https:// (reject plain http:// while keeping mailto: allowed)
//   2. Reject common opaque URL shorteners (bit.ly, tinyurl.com, t.co, etc.)
//   3. Extract clean unique domains from public URLHaus / OpenPhish feeds

export const URL_SHORTENERS = new Set([
  "bit.ly", "tinyurl.com", "t.co", "goo.gl", "ow.ly", "is.gd", "buff.ly",
  "cutt.ly", "rb.gy", "shorturl.at", "rebrand.ly", "tiny.cc", "v.gd",
  "bit.do", "s.id", "lnkd.in", "t.ly", "clck.ru", "adf.ly", "short.io",
  "bl.ink", "snip.ly",
]);

const HTTP_LINK_RE = /http:\/\/[^\s<>"')\]]+/i;
const HOST_IN_TEXT_RE = /((?:[a-z][a-z0-9+.-]*:\/\/)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}(?::[0-9]{1,5})?(?:\/[^\s<>"')\]]*)?)/gi;
const VALID_DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

export function normalizeHost(raw: string): string | null {
  const cleaned = raw.trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/^www\./, "");
  const host = cleaned.split("/")[0]?.split(":")[0] ?? "";
  if (!host || host.length < 3 || host.length > 253) return null;
  if (IPV4_RE.test(host) || host === "localhost" || host.endsWith(".local")) return null;
  if (!VALID_DOMAIN_RE.test(host)) return null;
  return host;
}

export function isUrlShortener(host: string): boolean {
  const h = host.toLowerCase().replace(/^www\./, "");
  for (const s of URL_SHORTENERS) {
    if (h === s || h.endsWith("." + s)) return true;
  }
  return false;
}

export type LinkSafetyResult =
  | { ok: true }
  | { ok: false; reason: "https_required" }
  | { ok: false; reason: "shortener_blocked"; host: string };

export function checkLinkSafety(text: string): LinkSafetyResult {
  if (!text) return { ok: true };
  if (HTTP_LINK_RE.test(text)) {
    return { ok: false, reason: "https_required" };
  }
  for (const m of text.matchAll(HOST_IN_TEXT_RE)) {
    const token = m[1] ?? "";
    // Ignore email addresses (e.g. mailto:help@example.org or plain user@example.org)
    const start = m.index ?? 0;
    if (start > 0 && text[start - 1] === "@") continue;
    const host = normalizeHost(token);
    if (host && isUrlShortener(host)) {
      return { ok: false, reason: "shortener_blocked", host };
    }
  }
  return { ok: true };
}

/** Parse a public URLHaus / OpenPhish plain-text feed into unique normalized domains (capped). */
export function extractFeedDomains(rawText: string, maxDomains = 5000): string[] {
  const seen = new Set<string>();
  for (const rawLine of rawText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    // Support hostfile format ("127.0.0.1 evil.example") and URL list format ("https://evil.example/path")
    const parts = line.split(/\s+/);
    const candidate = parts.length >= 2 && (parts[0] === "127.0.0.1" || parts[0] === "0.0.0.0") ? parts[1] : parts[0];
    if (!candidate) continue;
    let host: string | null = null;
    try {
      if (/^https?:\/\//i.test(candidate)) {
        host = normalizeHost(new URL(candidate).hostname);
      } else {
        host = normalizeHost(candidate);
      }
    } catch {
      host = normalizeHost(candidate);
    }
    if (!host) continue;
    seen.add(host);
    if (seen.size >= maxDomains) break;
  }
  return [...seen];
}
