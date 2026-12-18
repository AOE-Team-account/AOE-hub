import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { sendEmail, isEmailConfigured } from "@/lib/email/send";
import { canadianNoticeForwardEmail, canadianSenderToldEmail } from "@/lib/moderation/takedown-email";
import { refuseCrossSite } from "@/lib/origin-guard";

export const runtime = "nodejs";

// Policy item 9: Canadian "notice and notice" (Copyright Act s.41.26). The Creator
// forwards a Canadian-only notice to the member who posted the item and tells the
// sender; nothing is removed by this. Every write goes through the database's
// server-only functions (they check the Creator role again). The panel reads the
// list with list_canadian_notices().
//   start          { notice_id, no_demand: true, note? }  no_demand = the notice has no
//                  settlement offer and no demand for money or personal information
//   forward        { record_id }  email the notice to the member, then tell the sender
//   not_forwarded  { record_id, reason }  record why not, then tell the sender
//   tell_sender    { record_id }  send the sender's email again
//   report_suit    { record_id }  the sender reports a court action (keeps the record 12 months)
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = (v: unknown) => (typeof v === "string" && UUID.test(v) ? v : null);
const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 1000) : null);
const bad = () => NextResponse.json({ error: "Bad request." }, { status: 400 });
type Svc = ReturnType<typeof createServiceRoleClient>;

async function tellSender(svc: Svc, staff: string, record: string) {
  const { data: r } = await svc.from("canadian_notice_records").select("notice_id, status, not_forwarded_reason").eq("id", record).maybeSingle();
  if (!r || r.status === "to_forward") return { ok: false, error: "Forward the notice (or record why not) first.", status: 409 };
  const { data: n } = await svc.from("takedown_notices").select("claimant_email, infringing_url, sender_details_erased_at").eq("id", r.notice_id).maybeSingle();
  if (!n || n.sender_details_erased_at) return { ok: false, error: "The sender's details are no longer kept.", status: 409 };
  const mail = canadianSenderToldEmail(n.infringing_url as string, r.status === "forwarded", (r.not_forwarded_reason as string | null) ?? null);
  if (!(await sendEmail(n.claimant_email as string, mail.subject, mail.text))) {
    return { ok: false, error: "The email to the sender could not be sent. Try tell_sender again.", status: 502 };
  }
  const { error } = await svc.rpc("mark_canadian_claimant_told", { p_staff: staff, p_record: record });
  if (error) return { ok: false, error: "The email was sent but could not be recorded.", status: 500 };
  return { ok: true, error: "", status: 200 };
}

export async function POST(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;
  const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const action = typeof b.action === "string" ? b.action : "";

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  const { data: allowed } = await supabase.rpc("can_manage_copyright_strikes");
  if (allowed !== true) return NextResponse.json({ error: "Unlock the Creator panel first." }, { status: 403 });

  const svc = createServiceRoleClient();
  const staff = user.id;
  const fail = (e: { code?: string; message: string }) =>
    NextResponse.json({ error: e.code === "22023" ? e.message : "Could not save." }, { status: e.code === "22023" ? 409 : 500 });

  if (action === "start") {
    const n = id(b.notice_id);
    if (!n || typeof b.no_demand !== "boolean") return bad();
    const { data, error } = await svc.rpc("start_canadian_forwarding", { p_staff: staff, p_notice: n, p_no_demand: b.no_demand, p_note: text(b.note) });
    if (error) return fail(error);
    return NextResponse.json({ ok: true, record_id: data });
  }

  const r = id(b.record_id);
  if (!r) return bad();
  if (action === "report_suit") {
    const { data, error } = await svc.rpc("report_canadian_notice_suit", { p_staff: staff, p_record: r });
    if (error) return fail(error);
    return NextResponse.json({ ok: true, retain_until: data });
  }
  if (!["forward", "not_forwarded", "tell_sender"].includes(action)) return bad();
  if (!isEmailConfigured()) return NextResponse.json({ error: "Email (BREVO_API_KEY) is not set, so nothing can be forwarded." }, { status: 503 });

  if (action === "forward") {
    const { data: detail, error } = await svc.rpc("canadian_notice_for_forwarding", { p_staff: staff, p_record: r });
    if (error) return fail(error);
    const d = detail as Record<string, unknown>;
    const to = typeof d.uploader_email === "string" ? d.uploader_email : "";
    if (!to) return NextResponse.json({ error: "The member's account has no email any more. Use not_forwarded with the reason." }, { status: 409 });
    const mail = canadianNoticeForwardEmail(d);
    if (!(await sendEmail(to, mail.subject, mail.text))) {
      return NextResponse.json({ error: "The email could not be sent. Nothing was marked as forwarded." }, { status: 502 });
    }
    const { error: markError } = await svc.rpc("mark_canadian_notice_forwarded", { p_staff: staff, p_record: r, p_uploader_email: to });
    if (markError) return NextResponse.json({ error: "The notice was emailed but could not be recorded. Tell the developer." }, { status: 500 });
  } else if (action === "not_forwarded") {
    const reason = text(b.reason);
    if (!reason) return bad();
    const { error } = await svc.rpc("mark_canadian_notice_not_forwarded", { p_staff: staff, p_record: r, p_reason: reason });
    if (error) return fail(error);
  }
  const told = await tellSender(svc, staff, r);
  if (!told.ok) return NextResponse.json({ error: told.error }, { status: told.status });
  return NextResponse.json({ ok: true });
}
