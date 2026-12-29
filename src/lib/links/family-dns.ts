// Cloudflare's family-safe resolver. When it blocks a site it answers 0.0.0.0.
// This is the ONLY network call made about a member's link: the link itself is never opened by the server.

export const FAMILY_DNS_URL = "https://family.cloudflare-dns.com/dns-query";
export type DnsVerdict = "ok" | "blocked" | "missing" | "unavailable";

const HOST_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
const CACHE_MS = 5 * 60 * 1000;
const cache = new Map<string, { verdict: DnsVerdict; until: number }>();

export function verdictFromAnswer(body: unknown): DnsVerdict {
  const b = body as { Status?: unknown; Answer?: { type?: number; data?: string }[]; Comment?: unknown } | null;
  if (!b || typeof b.Status !== "number") return "unavailable";
  const answers = Array.isArray(b.Answer) ? b.Answer : [];
  const a = answers.filter((x) => x?.type === 1).map((x) => String(x.data));
  const comment = JSON.stringify(b.Comment ?? "");
  if (a.includes("0.0.0.0") || /EDE\(1[5-7]\)/.test(comment)) return "blocked";
  if (b.Status === 3) return "missing"; // no such name
  if (b.Status !== 0) return "unavailable";
  return a.length > 0 ? "ok" : "missing";
}

export async function checkFamilyDns(host: string, opts: { fresh?: boolean; fetcher?: typeof fetch } = {}): Promise<DnsVerdict> {
  const name = host.trim().toLowerCase();
  if (!HOST_RE.test(name) || name.length > 253) return "missing";
  const now = Date.now();
  const hit = cache.get(name);
  if (!opts.fresh && hit && hit.until > now) return hit.verdict;
  let verdict: DnsVerdict = "unavailable";
  try {
    const res = await (opts.fetcher ?? fetch)(`${FAMILY_DNS_URL}?name=${encodeURIComponent(name)}&type=A`, {
      headers: { accept: "application/dns-json" },
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) verdict = verdictFromAnswer(await res.json());
  } catch {
    verdict = "unavailable";
  }
  if (verdict !== "unavailable") {
    if (cache.size > 2000) cache.clear();
    cache.set(name, { verdict, until: now + CACHE_MS });
  }
  return verdict;
}
