import "server-only";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { sendEmailMessageDetailed, isEmailConfigured } from "@/lib/email/send";
import { signingKey } from "@/lib/server-secrets";
import { siteUrl } from "@/lib/site-private";
import { CONTACT_EMAIL } from "@/lib/site";
import { STATIC_TABLES, isStaticLanguage, matchStaticLanguage, translateKey, type StaticLanguage, type UiKey } from "@/lib/i18n/strings";
import {
  DIGEST_MAX_PER_RUN, DIGEST_MIN_DAYS_BETWEEN, DIGEST_NEWS_MAX, DIGEST_NEWS_MAX_AGE_DAYS, DIGEST_OFFICIAL_SITE, DIGEST_PINNED_MAX,
  DIGEST_SENDER_NAME, canReceiveDigest, postMatchesAnyCountry,
} from "./config";
import { makeDigestToken } from "./token";
import { plainExcerpt, renderDigest, type DigestContent, type DigestItem } from "./render";

export const digestKey = () => signingKey("aoehub-weekly-digest");
const base = () => siteUrl() || DIGEST_OFFICIAL_SITE;

export function digestLinks(userId: string) {
  const key = digestKey();
  const root = base();
  return {
    unsubscribe: `${root}/digest?t=${makeDigestToken(key, "u", userId)}`,
    parentOff: `${root}/digest?t=${makeDigestToken(key, "p", userId)}`,
    // One-click address for the List-Unsubscribe header: the mail program POSTs to it.
    oneClick: `${root}/api/digest/unsubscribe?t=${makeDigestToken(key, "u", userId)}`,
  };
}

function langFor(code: string | null): StaticLanguage {
  if (code && isStaticLanguage(code)) return code;
  return (code && matchStaticLanguage(code)) || "en";
}
const tFor = (lang: StaticLanguage) => (key: string, params?: Record<string, string | number>) => translateKey(STATIC_TABLES[lang], key as UiKey, params);

interface PostRow { id: string; title: string | null; body: string; country: string | null; author_id: string; created_at: string }
export interface DigestSource { pinned: DigestItem[]; news: { country: string | null; item: DigestItem }[] }

// The week's content, read once for every member: the pinned AOE Experience Board posts and the recent
// Buzzora posts (each with its own country text). Which news a member gets is decided later, on the server.
export async function loadDigestSource(): Promise<DigestSource> {
  const db = createServiceRoleClient();
  const root = base();
  const item = (p: PostRow, path: string): DigestItem => ({
    title: (p.title?.trim() || plainExcerpt(p.body, 80)) || "AOEhub",
    excerpt: plainExcerpt(p.body),
    url: `${root}/${path}/${p.id}`,
  });
  const since = new Date(Date.now() - DIGEST_NEWS_MAX_AGE_DAYS * 86_400_000).toISOString();
  const [pinnedRes, newsRes] = await Promise.all([
    db.from("experience_posts").select("id, title, body, country, author_id, created_at").eq("board", "experience").eq("pinned", true).is("deleted_at", null).order("created_at", { ascending: false }).limit(DIGEST_PINNED_MAX * 3),
    db.from("experience_posts").select("id, title, body, country, author_id, created_at").eq("board", "buzzora").is("deleted_at", null).gte("created_at", since).order("created_at", { ascending: false }).limit(200),
  ]);
  if (pinnedRes.error || newsRes.error) throw new Error("Could not read the posts.");
  const rows = [...((pinnedRes.data ?? []) as PostRow[]), ...((newsRes.data ?? []) as PostRow[])];
  // The service key skips the row rules, so apply the same one by hand: only posts by active accounts.
  const authors = [...new Set(rows.map((r) => r.author_id))];
  const { data: active } = authors.length ? await db.from("profiles").select("id").in("id", authors).eq("account_status", "active") : { data: [] };
  const ok = new Set((active ?? []).map((a: { id: string }) => a.id));
  return {
    pinned: ((pinnedRes.data ?? []) as PostRow[]).filter((p) => ok.has(p.author_id)).slice(0, DIGEST_PINNED_MAX).map((p) => item(p, "experience")),
    news: ((newsRes.data ?? []) as PostRow[]).filter((p) => ok.has(p.author_id)).map((p) => ({ country: p.country, item: item(p, "buzzora") })),
  };
}

/** The member's content: all pinned posts plus up to two news items for THEIR country (matching happens here, never in Brevo). */
export function contentFor(source: DigestSource, countries: readonly string[] | null): DigestContent {
  return {
    pinned: source.pinned,
    news: countries && countries.length ? source.news.filter((n) => postMatchesAnyCountry(n.country, countries)).slice(0, DIGEST_NEWS_MAX).map((n) => n.item) : [],
  };
}

export function buildDigestMessage(userId: string, language: string | null, content: DigestContent) {
  const links = digestLinks(userId);
  const mail = renderDigest(tFor(langFor(language)), content, links, { name: DIGEST_SENDER_NAME, email: CONTACT_EMAIL ?? "", site: DIGEST_OFFICIAL_SITE });
  return {
    subject: mail.subject, text: mail.text, html: mail.html,
    headers: { "List-Unsubscribe": `<${links.oneClick}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
  };
}

export interface DigestRunResult { sent: number; skippedNothingToSend: number; skippedBadAddress: number; failed: number; notMarked: number; due: number; dry: boolean }

export async function runWeeklyDigest(opts: { dry: boolean; budgetMs: number }): Promise<DigestRunResult> {
  if (!isEmailConfigured() || !siteUrl()) throw new Error("not_configured");
  const db = createServiceRoleClient();
  const source = await loadDigestSource();
  const started = Date.now();
  const result: DigestRunResult = { sent: 0, skippedNothingToSend: 0, skippedBadAddress: 0, failed: 0, notMarked: 0, due: 0, dry: opts.dry };
  const seen: string[] = [];
  const markHandled = async (userId: string) => {
    const { data, error } = await db.rpc("digest_mark_sent", { p_user: userId });
    if (error || data !== true) {
      result.notMarked++;
      console.error("weekly-digest: could not record a handled member");
    }
  };
  while (result.due < DIGEST_MAX_PER_RUN && Date.now() - started < opts.budgetMs) {
    const { data, error } = await db.rpc("digest_due_members", { p_limit: 100, p_exclude: seen, p_min_days: DIGEST_MIN_DAYS_BETWEEN });
    if (error) throw new Error("Could not list the members.");
    const batch = (data ?? []) as { user_id: string; email: string; language: string | null; countries: string[] | null; opt_in: boolean; parent_off: boolean }[];
    if (batch.length === 0) break;
    for (const m of batch) {
      seen.push(m.user_id);
      if (!canReceiveDigest(m)) continue;
      result.due++;
      // DG-4: claim this member first. Another run that already claimed them (or that marked them) gets false.
      if (!opts.dry) {
        const claim = await db.rpc("digest_claim", { p_user: m.user_id, p_min_days: DIGEST_MIN_DAYS_BETWEEN });
        if (claim.error) throw new Error("Could not claim a member.");
        if (claim.data !== true) { result.due--; continue; }
      }
      const content = contentFor(source, m.countries);
      if (content.pinned.length === 0 && content.news.length === 0) {
        result.skippedNothingToSend++;
        if (!opts.dry) await markHandled(m.user_id);
        continue;
      }
      if (opts.dry) { result.sent++; continue; }
      // Only the address, subject, text, html and unsubscribe headers go to Brevo. Never the country.
      const outcome = await sendEmailMessageDetailed(m.email, buildDigestMessage(m.user_id, m.language, content));
      if (outcome === "sent") {
        result.sent++;
        await markHandled(m.user_id);
      } else if (outcome === "bad_recipient") {
        // DG-5: this one address was refused. Skip it this week (it is tried again next week) and do not fail the job.
        result.skippedBadAddress++;
        await markHandled(m.user_id);
      } else {
        result.failed++;
        await db.rpc("digest_release", { p_user: m.user_id });
        // A problem that hits every member (key, plan, Brevo down): stop instead of trying everyone.
        if (result.sent === 0 && result.failed >= 5) return result;
      }
    }
  }
  return result;
}
