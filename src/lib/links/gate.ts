import "server-only";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { checkLinkSafety } from "./safety";
import { checkFamilyDns } from "./family-dns";
import { isApprovedHost, memberSiteProblem, parseLink, siteKey } from "./member-sites";

// Decides whether one outside link may be posted, for new posts and replacements alike.

type Db = ReturnType<typeof createServiceRoleClient>;

export const LINK_MESSAGES: Record<string, string> = {
  "link-invalid": "Hmm, that link looks a little off. Could you paste the full address starting with https://?",
  "link-blocked": "Sorry, we can't share that link. It didn't pass our safety check.",
  "link-unsafe-host": "We can't use that kind of address. Could you share your website's plain, full address instead?",
  "link-lookalike": "That address looks a lot like another well-known website, so we can't use it. Could you double-check the spelling?",
  "link-not-found": "We couldn't find that website. Could you double-check the spelling?",
  "site-too-new": "Your own website can be added once your account is a week old. Until then, one of the trusted sites works great!",
  "site-limit": "You already have 3 websites of your own here. Remove one below to make room for a new one.",
  "site-not-allowed": "Your account can't add its own websites right now.",
  "link-host": "That website isn't on our trusted list yet.",
  "link-shortener": "Shortened links (such as bit.ly or tinyurl.com) are not allowed here. Please paste the full https:// link instead.",
  "link-redirector": "Redirect links (such as google.com/url or l.facebook.com) are not allowed here. Please paste the direct https:// destination link instead.",
};

export type LinkRefusal = { ok: false; code: string; error: string; host?: string; status: number };
export type GatedLink = { ok: true; url: string; host: string; memberSiteId: string | null; pending: boolean };

const refuse = (code: string, host?: string): LinkRefusal => ({ ok: false, code, error: LINK_MESSAGES[code] ?? LINK_MESSAGES["link-invalid"], host, status: 400 });

export function refusalResponse(r: LinkRefusal) {
  return { body: { error: r.error, code: r.code, host: r.host }, init: { status: r.status } };
}

export async function gateLink(db: Db, userId: string, raw: string, approved: readonly string[]): Promise<GatedLink | LinkRefusal> {
  const parsed = parseLink(raw);
  if (!parsed.ok) return refuse(parsed.problem === "ip" || parsed.problem === "port" ? "link-unsafe-host" : "link-invalid");
  const { url, host } = parsed;
  const safety = checkLinkSafety(url.href);
  if (!safety.ok) {
    // Say what is really wrong: a shortened or redirect link is refused even though it starts with https://.
    if (safety.reason === "shortener_blocked") return refuse("link-shortener", host);
    if (safety.reason === "redirector_blocked") return refuse("link-redirector", host);
    return refuse("link-invalid");
  }

  if (isApprovedHost(host, approved)) return { ok: true, url: url.href, host, memberSiteId: null, pending: false };

  const problem = memberSiteProblem(raw, approved);
  if (problem) return refuse(problem === "lookalike" ? "link-lookalike" : problem === "invalid" ? "link-invalid" : "link-unsafe-host", host);

  const block = await db.rpc("blocked_link_check", { p_text: url.href });
  if (block.data) return refuse("link-blocked", host);

  // Look at the exact address, and at the bare name too when "www." was given.
  const key = siteKey(host);
  let verdict = block.error ? ("unavailable" as const) : await checkFamilyDns(host);
  if (verdict === "ok" && key !== host) {
    const bare = await checkFamilyDns(key);
    if (bare === "blocked") verdict = "blocked";
  }
  if (verdict === "blocked") return refuse("link-blocked", host);
  if (verdict === "missing") return refuse("link-not-found", host);

  const pending = verdict !== "ok";
  const { data, error } = await db.rpc("claim_member_link_site", { p_user: userId, p_host: key, p_verdict: pending ? "pending" : "ok" });
  if (error || !data) {
    console.error("Could not check a member website:", error?.message);
    return refuse("link-host", host);
  }
  const claim = data as { ok: boolean; id?: string; code?: string };
  if (!claim.ok || !claim.id) return refuse(claim.code ?? "link-host", host);
  return { ok: true, url: url.href, host, memberSiteId: claim.id, pending };
}

/** Columns to store with a gated link. */
export function linkColumns(l: GatedLink) {
  return l.memberSiteId
    ? { member_site_id: l.memberSiteId, link_status: l.pending ? "pending" : "ok", link_checked_at: l.pending ? null : new Date().toISOString() }
    : {};
}

/** Gives back a brand-new site slot when the post it was claimed for never happened. */
export async function releaseUnusedSites(db: Db, links: GatedLink[]) {
  for (const id of new Set(links.map((l) => l.memberSiteId).filter((x): x is string => !!x))) {
    const { count, error } = await db.from("file_assets").select("id", { count: "exact", head: true }).eq("member_site_id", id);
    if (!error && count === 0) {
      await db.from("member_link_sites").delete().eq("id", id).in("status", ["pending", "active"]).gt("created_at", new Date(Date.now() - 5 * 60_000).toISOString());
    }
  }
}
