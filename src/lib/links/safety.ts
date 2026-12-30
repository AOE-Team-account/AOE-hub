// Free, no-API-key link safety helpers:
//   1. Require https:// (reject plain http:// while keeping mailto: allowed)
//   2. Reject common opaque URL shorteners (bit.ly, tinyurl.com, t.co, etc.)
//   3. Reject common open-redirect wrappers (google.com/url, l.facebook.com, youtube.com/redirect, etc.)
//   4. Extract clean unique domains from public URLHaus / OpenPhish feeds

export const URL_SHORTENERS = new Set([
  "bit.ly", "tinyurl.com", "t.co", "goo.gl", "ow.ly", "is.gd", "buff.ly",
  "cutt.ly", "rb.gy", "shorturl.at", "rebrand.ly", "tiny.cc", "v.gd",
  "bit.do", "s.id", "lnkd.in", "t.ly", "clck.ru", "adf.ly", "short.io",
  "bl.ink", "snip.ly",
]);

export const OPEN_REDIRECT_HOSTS = new Set([
  "out.reddit.com", "exit.sc", "href.li", "dereferer.me", "anonym.to",
  "l.facebook.com", "lm.facebook.com", "l.instagram.com", "l.messenger.com",
]);

export const OPEN_REDIRECT_HOST_PATHS: readonly (readonly [string, string])[] = [
  ["google.com", "/url"],
  ["youtube.com", "/redirect"],
  ["facebook.com", "/l.php"],
  ["vk.com", "/away.php"],
  ["t.umblr.com", "/redirect"],
  ["steamcommunity.com", "/linkfilter"],
  ["slack-redir.net", "/link"],
  ["bing.com", "/ck/a"],
  ["duckduckgo.com", "/l/"],
];

const HTTP_LINK_RE = /http:\/\/[^\s<>"')\]]+/i;
const HOST_IN_TEXT_RE = /((?:[a-z][a-z0-9+.-]*:\/\/)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}\.?(?::[0-9]{1,5})?(?:\/[^\s<>"')\]]*)?)/gi;
const VALID_DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

export function normalizeHost(raw: string): string | null {
  const withoutScheme = raw.trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  const authority = (withoutScheme.split(/[/?#]/)[0] ?? "").split("@").pop() ?? "";
  const host = (authority.split(":")[0] ?? "").replace(/^www\./, "").replace(/\.+$/, "");
  if (!host || host.length < 3 || host.length > 253) return null;
  if (IPV4_RE.test(host) || host === "localhost" || host.endsWith(".local")) return null;
  if (!VALID_DOMAIN_RE.test(host)) return null;
  return host;
}

export function isUrlShortener(host: string): boolean {
  const h = host.toLowerCase().replace(/^www\./, "").replace(/\.+$/, "");
  for (const s of URL_SHORTENERS) {
    if (h === s || h.endsWith("." + s)) return true;
  }
  return false;
}

/** Normalize a URL path before matching known redirector paths (decode %xx, collapse //, drop /./). */
function normalizeRedirectPath(rawPath: string): string {
  const qIdx = rawPath.indexOf("?");
  let pathPart = qIdx >= 0 ? rawPath.slice(0, qIdx) : rawPath;
  const queryPart = qIdx >= 0 ? rawPath.slice(qIdx) : "";
  for (let i = 0; i < 2; i++) {
    try {
      const dec = decodeURIComponent(pathPart);
      if (dec === pathPart) break;
      pathPart = dec;
    } catch {
      break;
    }
  }
  pathPart = pathPart.toLowerCase().replace(/\\/g, "/").replace(/\/+/g, "/").replace(/\/(?:\.\/)+/g, "/");
  return pathPart + queryPart;
}

/** Returns the matched open-redirect pattern if rawUrl is a known redirect wrapper, else null. */
export function isOpenRedirectUrl(rawUrl: string): string | null {
  const withoutScheme = rawUrl.trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  const slashIdx = withoutScheme.indexOf("/");
  const rawAuth = slashIdx >= 0 ? withoutScheme.slice(0, slashIdx) : withoutScheme;
  const hostPart = (rawAuth.split("@").pop() ?? "").split(":")[0] ?? "";
  const host = hostPart.replace(/^www\./, "").replace(/\.+$/, "");
  const path = slashIdx >= 0 ? normalizeRedirectPath(withoutScheme.slice(slashIdx)) : "";
  if (!host) return null;

  for (const rh of OPEN_REDIRECT_HOSTS) {
    if (host === rh || host.endsWith("." + rh)) return rh;
  }
  if (path) {
    for (const [reqHost, reqPath] of OPEN_REDIRECT_HOST_PATHS) {
      if (host === reqHost || host.endsWith("." + reqHost)) {
        if (
          path === reqPath ||
          path.startsWith(reqPath + "?") ||
          path.startsWith(reqPath + "/") ||
          (reqPath.endsWith("/") && path.startsWith(reqPath))
        ) {
          return reqHost + reqPath;
        }
      }
    }
  }
  return null;
}

export type LinkSafetyResult =
  | { ok: true }
  | { ok: false; reason: "https_required" }
  | { ok: false; reason: "shortener_blocked"; host: string }
  | { ok: false; reason: "redirector_blocked"; host: string };

/** True only for a plain email address (user@host or mailto:user@host), never a URL with userinfo (https://user@host). */
function isEmailAt(text: string, atIndex: number): boolean {
  let i = atIndex - 1;
  while (i >= 0 && !/[\s<>"'()\[\]]/.test(text[i])) i--;
  const prefix = text.slice(i + 1, atIndex);
  return !prefix.includes("://");
}

export function checkLinkSafety(text: string): LinkSafetyResult {
  if (!text) return { ok: true };
  if (HTTP_LINK_RE.test(text)) {
    return { ok: false, reason: "https_required" };
  }
  for (const m of text.matchAll(HOST_IN_TEXT_RE)) {
    const token = m[1] ?? "";
    // Ignore plain email addresses (e.g. mailto:help@example.org or user@example.org),
    // but still inspect URLs carrying userinfo@ (e.g. https://safe.com@bit.ly/evil).
    const start = m.index ?? 0;
    if (start > 0 && text[start - 1] === "@" && isEmailAt(text, start - 1)) continue;
    const host = normalizeHost(token);
    if (host && isUrlShortener(host)) {
      return { ok: false, reason: "shortener_blocked", host };
    }
    const redirector = isOpenRedirectUrl(token);
    if (redirector) {
      return { ok: false, reason: "redirector_blocked", host: redirector };
    }
  }
  return { ok: true };
}

function feedCandidates(rawText: string): string[] {
  const out: string[] = [];
  for (const rawLine of rawText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split(/\s+/);
    const candidate = parts.length >= 2 && (parts[0] === "127.0.0.1" || parts[0] === "0.0.0.0") ? parts[1] : parts[0];
    if (candidate) out.push(candidate);
  }
  return out;
}

function feedHost(candidate: string): string | null {
  try {
    if (/^https?:\/\//i.test(candidate)) return normalizeHost(new URL(candidate).hostname);
    return normalizeHost(candidate);
  } catch {
    return normalizeHost(candidate);
  }
}

/** Same shape as private.normalize_link in the database. */
export function normalizeLinkPattern(raw: string): string {
  return raw.trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/^www\./, "").replace(/\/+$/, "");
}

const under = (host: string, parent: string) => host === parent || host.endsWith("." + parent);

/**
 * Splits a public threat feed. Normally the whole domain is blocked. On an approved site
 * (GitHub, Google Drive, YouTube...) one bad file must not shut the whole site, so only that
 * exact address is blocked. The same goes for a whole shared host such as github.io itself.
 */
export function extractFeedEntries(
  rawText: string,
  opts: { maxDomains?: number; maxUrls?: number; approvedHosts?: readonly string[]; isShared?: (host: string) => boolean } = {}
): { domains: string[]; urls: string[] } {
  const maxDomains = opts.maxDomains ?? 5000;
  const maxUrls = opts.maxUrls ?? 3000;
  const approved = (opts.approvedHosts ?? []).map((h) => h.trim().toLowerCase().replace(/^www\./, "")).filter(Boolean);
  const domains = new Set<string>();
  const urls = new Set<string>();
  for (const candidate of feedCandidates(rawText)) {
    if (domains.size >= maxDomains && (urls.size >= maxUrls || approved.length === 0)) break;
    const host = feedHost(candidate);
    if (!host) continue;
    // A feed domain above an approved host (steampowered.com over store.steampowered.com) would block it too.
    const guarded = approved.some((a) => under(host, a) || a.endsWith("." + host)) || (opts.isShared?.(host) ?? false);
    if (!guarded) {
      if (domains.size < maxDomains) domains.add(host);
      continue;
    }
    if (urls.size >= maxUrls) continue;
    let pattern: string;
    try {
      const u = new URL(/^https?:\/\//i.test(candidate) ? candidate : "https://" + candidate);
      u.hash = "";
      pattern = normalizeLinkPattern(u.href);
    } catch {
      continue;
    }
    const slash = pattern.indexOf("/");
    // A bare home page has nothing exact to block.
    if (slash < 0 || slash === pattern.length - 1 || pattern.length > 300 || /[\s<>"')\]]/.test(pattern)) continue;
    urls.add(pattern);
  }
  return { domains: [...domains], urls: [...urls] };
}

/** Parse a public URLHaus / OpenPhish plain-text feed into unique normalized domains (capped). */
export function extractFeedDomains(rawText: string, maxDomains = 5000, approvedHosts: readonly string[] = []): string[] {
  return extractFeedEntries(rawText, { maxDomains, approvedHosts }).domains;
}

/** URLhaus API answer (query_status + urls) as one address per line, live ones preferred. */
export function urlhausApiToText(body: unknown): string {
  const b = body as { query_status?: string; urls?: { url?: unknown; url_status?: unknown }[] | null } | null;
  if (!b || b.query_status !== "ok" || !Array.isArray(b.urls)) return "";
  const all = b.urls.filter((u) => typeof u?.url === "string" && !/\s/.test(u.url as string));
  const ordered = [...all.filter((u) => u.url_status === "online"), ...all.filter((u) => u.url_status !== "online")];
  return ordered.map((u) => u.url as string).join("\n");
}
