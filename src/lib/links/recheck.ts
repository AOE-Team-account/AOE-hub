import "server-only";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { checkFamilyDns, type DnsVerdict } from "./family-dns";

type Db = ReturnType<typeof createServiceRoleClient>;
interface LinkRow { id: string; link_url: string | null; link_host: string | null; link_status: string; link_hidden_reason: string | null; member_site_id: string | null }
const COLS = "id, link_url, link_host, link_status, link_hidden_reason, member_site_id";

export function hostOfLink(raw: string | null, stored?: string | null): string | null {
  try { return new URL(raw ?? "").hostname.toLowerCase(); } catch { return stored || null; }
}

async function inBatches<T>(items: T[], width: number, fn: (t: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => { while (i < items.length) await fn(items[i++]); }));
}

async function allLinks(db: Db, onlyPending: boolean, cap: number): Promise<LinkRow[]> {
  const out: LinkRow[] = [];
  while (out.length < cap) {
    const base = db.from("file_assets").select(COLS).eq("is_link", true);
    const q = onlyPending ? base.eq("link_status", "pending") : base.or("link_hidden_reason.is.null,link_hidden_reason.neq.removed");
    const { data, error } = await q.order("link_checked_at", { ascending: true, nullsFirst: true }).order("id").range(out.length, out.length + 999);
    if (error) throw new Error(error.message);
    out.push(...((data ?? []) as LinkRow[]));
    if (!data || data.length < 1000) break;
  }
  return out;
}

/**
 * Re-checks posted links against the block list and Cloudflare family DNS. Only DNS lookups are made.
 * onlyPending: just the links still waiting (run often). Otherwise every link, plus the daily list for the Creator.
 */
export async function recheckLinks({ onlyPending = false }: { onlyPending?: boolean } = {}) {
  const db = createServiceRoleClient();
  const links = await allLinks(db, onlyPending, onlyPending ? 200 : 20000);
  const stats = { checked: 0, hidden: 0, cleared: 0, waiting: 0, newSites: 0 };

  let sites: { id: string; host: string; status: string }[] = [];
  if (!onlyPending || links.length > 0) {
    let q = db.from("member_link_sites").select("id, host, status").neq("status", "removed");
    if (onlyPending) q = q.in("id", [...new Set(links.map((l) => l.member_site_id).filter(Boolean) as string[])]);
    const { data, error } = await q.limit(10000);
    if (error) throw new Error(error.message);
    sites = (data ?? []) as typeof sites;
  }

  const verdicts = new Map<string, DnsVerdict>();
  const hosts = new Set<string>(sites.map((s) => s.host));
  for (const l of links) { const h = hostOfLink(l.link_url, l.link_host); if (h) hosts.add(h); }
  // Whatever is not reached in time counts as "unavailable" and is first in line next run.
  const stopAt = Date.now() + (onlyPending ? 20_000 : 50_000);
  await inBatches([...hosts], 16, async (h) => { verdicts.set(h, Date.now() > stopAt ? "unavailable" : await checkFamilyDns(h, { fresh: true })); });

  const siteState = new Map<string, string>();
  const siteBlockedByLink = new Set<string>();
  for (const l of links) {
    const h = hostOfLink(l.link_url, l.link_host);
    if (l.member_site_id && h && verdicts.get(h) === "blocked") siteBlockedByLink.add(l.member_site_id);
  }
  for (const s of sites) {
    const v = verdicts.get(s.host);
    // A site saved as "example.org" may only answer on www.example.org, so a link's own answer counts for it.
    const linkOk = links.some((l) => l.member_site_id === s.id && verdicts.get(hostOfLink(l.link_url, l.link_host) ?? "") === "ok");
    const result = v === "blocked" || siteBlockedByLink.has(s.id) ? "blocked" : v === "ok" || linkOk ? "ok" : null;
    if (result) {
      const { error } = await db.rpc("record_member_site_check", { p_site: s.id, p_result: result });
      if (error) throw new Error(error.message);
      siteState.set(s.id, result === "ok" ? "active" : "blocked");
    } else siteState.set(s.id, s.status === "active" ? "unknown" : s.status);
  }

  let blocked = new Set<string>();
  if (links.length > 0) {
    const { data, error } = await db.rpc("blocked_posted_links");
    if (error) throw new Error(error.message);
    blocked = new Set(((data ?? []) as { asset_id: string }[]).map((r) => r.asset_id));
  }

  const fine: string[] = [];
  for (const l of links) {
    const h = hostOfLink(l.link_url, l.link_host);
    const v = h ? verdicts.get(h) : "missing";
    const state = l.member_site_id ? siteState.get(l.member_site_id) : "active";
    stats.checked++;
    let result: string | null = null;
    if (blocked.has(l.id)) result = "blocked";
    else if (v === "blocked" || state === "blocked") result = "dns";
    else if (l.link_status === "ok") { if (v !== "unavailable") fine.push(l.id); continue; }
    else if (l.link_hidden_reason === "reported") continue;
    else if (v === "ok" && state === "active") result = "ok";
    else if (!l.member_site_id && l.link_hidden_reason === "blocked" && v === "missing") result = "ok";
    else { stats.waiting++; continue; }
    if (l.link_status === "hidden" && l.link_hidden_reason === result) { fine.push(l.id); continue; }
    const { error } = await db.rpc("record_link_check", { p_asset: l.id, p_result: result });
    if (error) console.error("Could not save a link check:", error.message);
    else if (result === "ok") stats.cleared++;
    else stats.hidden++;
  }
  const now = new Date().toISOString();
  for (let i = 0; i < fine.length; i += 100) await db.from("file_assets").update({ link_checked_at: now }).in("id", fine.slice(i, i + 100));

  if (!onlyPending) {
    const { data, error } = await db.rpc("send_member_sites_digest");
    if (error) throw new Error(error.message);
    stats.newSites = Number(data ?? 0);
  }
  return stats;
}

export type ClickVerdict = { ok: true; url: string; host: string; memberSite: boolean } | { ok: false; why: "gone" | "unsafe" | "wait" };

/** Fresh look right before someone follows a link. */
export async function checkClick(assetId: string): Promise<ClickVerdict> {
  const db = createServiceRoleClient();
  const { data } = await db.from("file_assets").select(COLS + ", is_link, scan_status, file_posts!inner(deleted_at)").eq("id", assetId).maybeSingle();
  const l = data as unknown as (LinkRow & { is_link: boolean; scan_status: string; file_posts: { deleted_at: string | null } | null }) | null;
  if (!l || !l.file_posts || l.file_posts.deleted_at || !l.is_link || !l.link_url || l.scan_status !== "clean") return { ok: false, why: "gone" };
  if (l.link_status === "pending") return { ok: false, why: "wait" };
  if (l.link_status !== "ok") return { ok: false, why: "unsafe" };
  let url: URL;
  try { url = new URL(l.link_url); } catch { return { ok: false, why: "gone" }; }
  if (url.protocol !== "https:" || url.username || url.password) return { ok: false, why: "gone" };
  const host = url.hostname.toLowerCase();

  const block = await db.rpc("blocked_link_check", { p_text: url.href });
  if (block.error) return { ok: false, why: "wait" };
  if (block.data) {
    await db.rpc("record_link_check", { p_asset: l.id, p_result: "blocked" });
    return { ok: false, why: "unsafe" };
  }
  if (l.member_site_id) {
    const { data: site } = await db.from("member_link_sites").select("status").eq("id", l.member_site_id).maybeSingle();
    if (!site) return { ok: false, why: "wait" };
    if (site.status !== "active") return { ok: false, why: site.status === "pending" ? "wait" : "unsafe" };
    const v = await checkFamilyDns(host);
    if (v === "blocked") {
      await db.rpc("record_member_site_check", { p_site: l.member_site_id, p_result: "blocked" });
      return { ok: false, why: "unsafe" };
    }
    if (v !== "ok") return { ok: false, why: "wait" };
  }
  return { ok: true, url: url.href, host, memberSite: Boolean(l.member_site_id) };
}
