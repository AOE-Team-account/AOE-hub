import "server-only";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { sendEmailMessageDetailed, isEmailConfigured } from "@/lib/email/send";
import { signingKey } from "@/lib/server-secrets";
import { siteUrl } from "@/lib/site-private";
import { CONTACT_EMAIL } from "@/lib/site";
import { STATIC_TABLES } from "@/lib/i18n/server-tables";
import { isStaticLanguage, matchStaticLanguage, translateKey, type StaticLanguage, type UiKey } from "@/lib/i18n/strings";
import {
  DIGEST_MAX_PER_RUN, DIGEST_MIN_DAYS_BETWEEN, DIGEST_NEWS_MAX, DIGEST_NEWS_MAX_AGE_DAYS, DIGEST_OFFICIAL_SITE,
  DIGEST_SENDER_NAME, canReceiveDigest, pickPinnedForMember, postMatchesAnyCountry,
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
interface FileRow { id: string; title: string; description: string | null; author_id: string }
/** The most pinned items read from the database each run (a member gets at most DIGEST_PINNED_MAX of the ones they have not had). */
const DIGEST_PINNED_CANDIDATES = 30;
export interface DigestSource { pinned: DigestItem[]; news: { country: string | null; item: DigestItem }[] }

// The week's content, read once for every member: the pinned items (the Creator's pinned Experience Board posts, then posts and files
// pinned by Answerers and Verified members, newest pin first) and the recent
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
  const [pinnedRes, newsRes, memberPinsRes] = await Promise.all([
    db.from("experience_posts").select("id, title, body, country, author_id, created_at").eq("board", "experience").eq("pinned", true).is("deleted_at", null).order("created_at", { ascending: false }).limit(DIGEST_PINNED_CANDIDATES),
    db.from("experience_posts").select("id, title, body, country, author_id, created_at").eq("board", "buzzora").is("deleted_at", null).gte("created_at", since).order("created_at", { ascending: false }).limit(200),
    db.from("verified_pins").select("board, item_id, pinned_at").order("pinned_at", { ascending: false }).limit(DIGEST_PINNED_CANDIDATES),
  ]);
  if (pinnedRes.error || newsRes.error || memberPinsRes.error) throw new Error("Could not read the posts.");
  // Posts and files pinned by Answerers and Verified members. The service key skips the row rules, so check by hand
  // that each item is still there (not deleted); a pin is cleared by a notice or a warning or when the badge is lost.
  const pins = (memberPinsRes.data ?? []) as { board: "post" | "file"; item_id: string }[];
  const pinIds = (board: "post" | "file") => pins.filter((p) => p.board === board).map((p) => p.item_id);
  const [pinPostsRes, pinFilesRes] = await Promise.all([
    pinIds("post").length ? db.from("experience_posts").select("id, title, body, country, author_id, created_at").eq("board", "experience").is("deleted_at", null).in("id", pinIds("post")) : { data: [], error: null },
    pinIds("file").length ? db.from("file_posts").select("id, title, description, author_id").is("deleted_at", null).in("id", pinIds("file")) : { data: [], error: null },
  ]);
  if (pinPostsRes.error || pinFilesRes.error) throw new Error("Could not read the posts.");
  const pinPosts = new Map(((pinPostsRes.data ?? []) as PostRow[]).map((p) => [p.id, p]));
  const pinFiles = new Map(((pinFilesRes.data ?? []) as FileRow[]).map((f) => [f.id, f]));
  const rows = [
    ...((pinnedRes.data ?? []) as PostRow[]), ...((newsRes.data ?? []) as PostRow[]),
    ...pinPosts.values(), ...[...pinFiles.values()].map((f) => ({ author_id: f.author_id }) as PostRow),
  ];
  // The service key skips the row rules, so apply the same one by hand: only posts by active accounts.
  const authors = [...new Set(rows.map((r) => r.author_id))];
  const { data: active } = authors.length ? await db.from("profiles").select("id").in("id", authors).eq("account_status", "active") : { data: [] };
  const ok = new Set((active ?? []).map((a: { id: string }) => a.id));
  const keyed = (i: DigestItem, key: string): DigestItem => ({ ...i, key });
  const memberPinned: DigestItem[] = [];
  for (const p of pins) {
    if (p.board === "post") {
      const row = pinPosts.get(p.item_id);
      if (row && ok.has(row.author_id)) memberPinned.push(keyed(item(row, "experience"), `post:${row.id}`));
    } else {
      const f = pinFiles.get(p.item_id);
      if (f && ok.has(f.author_id)) {
        memberPinned.push(keyed({ title: f.title?.trim() || "AOEhub", excerpt: plainExcerpt(f.description ?? ""), url: `${root}/files/${f.id}` }, `file:${f.id}`));
      }
    }
  }
  const creatorPinned = ((pinnedRes.data ?? []) as PostRow[]).filter((p) => ok.has(p.author_id)).map((p) => keyed(item(p, "experience"), `post:${p.id}`));
  const seenKeys = new Set<string>();
  return {
    pinned: [...creatorPinned, ...memberPinned].filter((i) => !seenKeys.has(i.key!) && seenKeys.add(i.key!)),
    news: ((newsRes.data ?? []) as PostRow[]).filter((p) => ok.has(p.author_id)).map((p) => ({ country: p.country, item: item(p, "buzzora") })),
  };
}

/** The member's content: up to DIGEST_PINNED_MAX pinned items they have not been emailed before ("post:<id>" / "file:<id>" keys in `already`),
 *  plus up to two news items (for their saved countries if they have an old choice; matching happens here, never in Brevo). */
export function contentFor(source: DigestSource, countries: readonly string[] | null, already: ReadonlySet<string> = new Set()): DigestContent {
  return {
    pinned: pickPinnedForMember(source.pinned, already),
    // Members no longer choose countries (removed Dec 17, 2026): with no saved choice, the newest news from any
    // country is used. An older saved choice still narrows it.
    news: (countries && countries.length ? source.news.filter((n) => postMatchesAnyCountry(n.country, countries)) : source.news).slice(0, DIGEST_NEWS_MAX).map((n) => n.item),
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
      // Pinned items this member was already emailed in an earlier week are left out.
      const sentRes = await db.rpc("digest_sent_items", { p_user: m.user_id });
      if (sentRes.error) {
        // Without the list we could repeat items: give the member back and try again next run.
        if (!opts.dry) await db.rpc("digest_release", { p_user: m.user_id });
        result.failed++;
        if (result.sent === 0 && result.failed >= 5) return result;
        continue;
      }
      const already = new Set(((sentRes.data ?? []) as { board: string; item_id: string }[]).map((r) => `${r.board}:${r.item_id}`));
      const content = contentFor(source, m.countries, already);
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
        const keys = content.pinned.map((i) => i.key).filter((k): k is string => Boolean(k)).map((k) => k.split(":"));
        if (keys.length) {
          const rec = await db.rpc("digest_mark_items_sent", { p_user: m.user_id, p_boards: keys.map((k) => k[0]), p_ids: keys.map((k) => k[1]) });
          if (rec.error) console.error("weekly-digest: could not record the pinned items a member received");
        }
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
