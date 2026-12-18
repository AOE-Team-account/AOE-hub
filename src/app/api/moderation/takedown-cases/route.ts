import { createHash, randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { sendEmail, isEmailConfigured } from "@/lib/email/send";
import { counterNoticeEmail, noticeDecisionEmail } from "@/lib/moderation/takedown-email";
import { siteUrl } from "@/lib/site-private";
import { refuseCrossSite } from "@/lib/origin-guard";

export const runtime = "nodejs";

// Policy item 3: takedown case actions. This route checks, as the signed-in
// person, that the Creator panel is unlocked or that a Watcher finished two-step
// sign-in (can_handle_takedown_cases); every write then goes through the database's
// server-only functions, which check the role again. A Watcher may act only on
// cases about files and posts that have no active copyright strike (migration 34).
// Reading the queue is done in the panel with takedown_case_queue() and
// list_copyright_appeals().
//   decide          { notice_id, decision: under_review | removed | rejected, note? }
//   tell_sender     { notice_id }  email our decision + a one-time appeal link
//   forward         { counter_notice_id }  email the counter-notice to the notice sender
//   report_suit     { counter_notice_id }  the sender told us they filed a court action
//   restore         { counter_notice_id }  put the item back (window open, no court action)
//   end             { counter_notice_id, status: rejected | closed, reason? }
//   decide_appeal   { appeal_id, outcome: upheld | overturned, note? }
// Restoring is never automatic: the daily job only reminds the Creator.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = (v: unknown) => (typeof v === "string" && UUID.test(v) ? v : null);
const note = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 1000) : null);
const bad = () => NextResponse.json({ error: "Bad request." }, { status: 400 });

export async function POST(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;
  const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const action = typeof b.action === "string" ? b.action : "";

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  const { data: allowed } = await supabase.rpc("can_handle_takedown_cases");
  if (allowed !== true) return NextResponse.json({ error: "Unlock the Creator panel (or finish two-step sign-in as a Watcher) first." }, { status: 403 });

  const svc = createServiceRoleClient();
  const staff = user.id;
  let res: { data: unknown; error: { code?: string; message: string } | null };

  switch (action) {
    case "decide": {
      const n = id(b.notice_id);
      const d = typeof b.decision === "string" && ["under_review", "removed", "rejected"].includes(b.decision) ? b.decision : null;
      if (!n || !d) return bad();
      res = await svc.rpc("set_takedown_decision", { p_staff: staff, p_notice: n, p_decision: d, p_note: note(b.note) });
      break;
    }
    case "tell_sender": {
      const n = id(b.notice_id);
      if (!n) return bad();
      if (!isEmailConfigured() || !siteUrl()) {
        return NextResponse.json({ error: "Email (BREVO_API_KEY) or SITE_URL is not set, so the notice sender cannot be told." }, { status: 503 });
      }
      const { data: notice } = await svc.from("takedown_notices").select("claimant_email, infringing_url").eq("id", n).maybeSingle();
      const { data: dec } = await svc.from("takedown_notice_decisions").select("decision").eq("notice_id", n).maybeSingle();
      if (!notice || !dec) return NextResponse.json({ error: "Decide the notice first." }, { status: 409 });
      const token = randomBytes(32).toString("base64url");
      const hash = createHash("sha256").update(token).digest("hex");
      // Record first (so the link works the moment the email arrives); if the email
      // then fails, sending again replaces the link.
      res = await svc.rpc("record_notice_sender_told", { p_staff: staff, p_notice: n, p_token_hash: hash });
      if (res.error) break;
      const link = `${siteUrl()}/copyright/appeal?notice=${n}&token=${token}`;
      const mail = noticeDecisionEmail(dec.decision as string, notice.infringing_url as string, link, String(res.data));
      if (!(await sendEmail(notice.claimant_email as string, mail.subject, mail.text))) {
        return NextResponse.json({ error: "The email could not be sent. Try again." }, { status: 502 });
      }
      break;
    }
    case "forward": {
      const c = id(b.counter_notice_id);
      if (!c) return bad();
      if (!isEmailConfigured()) return NextResponse.json({ error: "Email (BREVO_API_KEY) is not set, so the counter-notice cannot be forwarded." }, { status: 503 });
      const detail = await svc.rpc("counter_notice_for_forwarding", { p_staff: staff, p_id: c });
      if (detail.error) { res = detail; break; }
      const row = detail.data as Record<string, unknown>;
      const mail = counterNoticeEmail(row);
      if (!(await sendEmail(String(row.claimant_email ?? ""), mail.subject, mail.text))) {
        return NextResponse.json({ error: "The email could not be sent. Nothing was marked as forwarded." }, { status: 502 });
      }
      res = await svc.rpc("mark_counter_notice_forwarded", { p_staff: staff, p_id: c });
      break;
    }
    case "report_suit":
    case "restore": {
      const c = id(b.counter_notice_id);
      if (!c) return bad();
      res = await svc.rpc(action === "restore" ? "restore_after_counter_notice" : "report_counter_notice_suit", { p_staff: staff, p_id: c });
      break;
    }
    case "end": {
      const c = id(b.counter_notice_id);
      const st = b.status === "rejected" || b.status === "closed" ? b.status : null;
      const reason = typeof b.reason === "string" ? b.reason : null;
      if (!c || !st) return bad();
      res = await svc.rpc("end_counter_notice", { p_staff: staff, p_id: c, p_status: st, p_reason: reason });
      break;
    }
    case "decide_appeal": {
      const a = id(b.appeal_id);
      const o = b.outcome === "upheld" || b.outcome === "overturned" ? b.outcome : null;
      if (!a || !o) return bad();
      res = await svc.rpc("decide_copyright_appeal", { p_staff: staff, p_id: a, p_outcome: o, p_note: note(b.note) });
      break;
    }
    default:
      return bad();
  }

  if (res.error) {
    if (res.error.code === "22023" || res.error.code === "23505") return NextResponse.json({ error: res.error.message }, { status: 409 });
    if (res.error.code === "42501") return NextResponse.json({ error: /^Only the Creator/.test(res.error.message) ? res.error.message : "Not allowed." }, { status: 403 });
    console.error(`takedown-cases ${action} failed:`, res.error.message);
    return NextResponse.json({ error: "Could not save. Please try again." }, { status: 500 });
  }
  return NextResponse.json({ ok: true, result: res.data ?? null });
}
