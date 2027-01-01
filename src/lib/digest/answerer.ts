import "server-only";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { sendEmailMessageDetailed, isEmailConfigured } from "@/lib/email/send";
import { siteUrl } from "@/lib/site-private";
import { CONTACT_EMAIL } from "@/lib/site";
import { STATIC_TABLES } from "@/lib/i18n/server-tables";
import { isStaticLanguage, matchStaticLanguage, translateKey, type StaticLanguage, type UiKey } from "@/lib/i18n/strings";
import { DIGEST_OFFICIAL_SITE, DIGEST_SENDER_NAME } from "./config";
import { makeDigestToken } from "./token";
import { digestKey } from "./run";
import { plainExcerpt } from "./render";
import { renderAnswererDigest, type QuestionItem } from "./answerer-render";

// The Answerers' daily email of new questions (migration 45). Reuses the weekly email's pieces: the same
// sender (Brevo), signing key, languages and excerpt. Sent only when there is at least one new question
// since the Answerer's last such email (at most 7 days back), never their own questions.
const base = () => siteUrl() || DIGEST_OFFICIAL_SITE;

function langFor(code: string | null): StaticLanguage {
  if (code && isStaticLanguage(code)) return code;
  return (code && matchStaticLanguage(code)) || "en";
}
const tFor = (lang: StaticLanguage) => (key: string, params?: Record<string, string | number>) => translateKey(STATIC_TABLES[lang], key as UiKey, params);

interface QuestionRow { id: string; title: string | null; body: string; author_id: string; created_at: string }

export interface AnswererDigestResult { sent: number; nothingNew: number; skippedBadAddress: number; failed: number; due: number; dry: boolean }

export async function runAnswererDigest(opts: { dry: boolean; budgetMs: number }): Promise<AnswererDigestResult> {
  if (!isEmailConfigured() || !siteUrl()) throw new Error("not_configured");
  const db = createServiceRoleClient();
  const started = Date.now();
  const result: AnswererDigestResult = { sent: 0, nothingNew: 0, skippedBadAddress: 0, failed: 0, due: 0, dry: opts.dry };

  const { data: due, error } = await db.rpc("answerer_digest_due", { p_limit: 500 });
  if (error) throw new Error("Could not list the Answerers.");
  const members = (due ?? []) as { user_id: string; email: string; language: string | null; last_at: string | null }[];
  if (members.length === 0) return result;

  // One read of the last 7 days of questions; each Answerer gets the ones after their own last email.
  const { data: qs, error: qErr } = await db.rpc("answerer_digest_questions", { p_since: new Date(Date.now() - 7 * 86_400_000).toISOString() });
  if (qErr) throw new Error("Could not read the questions.");
  const questions = (qs ?? []) as QuestionRow[];

  for (const m of members) {
    if (Date.now() - started > opts.budgetMs) break;
    const since = m.last_at ? Date.parse(m.last_at) : Date.now() - 86_400_000;
    const mine = questions.filter((q) => q.author_id !== m.user_id && Date.parse(q.created_at) > since);
    if (mine.length === 0) { result.nothingNew++; continue; }
    result.due++;
    if (opts.dry) { result.sent++; continue; }
    const claim = await db.rpc("answerer_digest_claim", { p_user: m.user_id });
    const row = (Array.isArray(claim.data) ? claim.data[0] : claim.data) as { claimed?: boolean; previous?: string | null } | null;
    if (claim.error || !row?.claimed) { result.due--; continue; }
    const items: QuestionItem[] = mine.slice(0, 20).map((q) => ({
      title: (q.title || plainExcerpt(q.body, 90)).slice(0, 200),
      excerpt: q.title ? plainExcerpt(q.body, 200) : "",
      url: base() + "/experience/" + q.id,
    }));
    const token = makeDigestToken(digestKey(), "a", m.user_id);
    const stop = base() + "/digest?t=" + token;
    const mail = renderAnswererDigest(tFor(langFor(m.language)), items, stop, { name: DIGEST_SENDER_NAME, email: CONTACT_EMAIL ?? "", site: DIGEST_OFFICIAL_SITE });
    const outcome = await sendEmailMessageDetailed(m.email, {
      subject: mail.subject, text: mail.text, html: mail.html,
      headers: { "List-Unsubscribe": "<" + base() + "/api/digest/unsubscribe?t=" + token + ">", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
    });
    if (outcome === "sent") result.sent++;
    else if (outcome === "bad_recipient") result.skippedBadAddress++;
    else {
      result.failed++;
      await db.rpc("answerer_digest_release", { p_user: m.user_id, p_previous: row.previous ?? null });
      if (result.sent === 0 && result.failed >= 5) return result;
    }
  }
  return result;
}
