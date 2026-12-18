import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { banHash, banHashMethod, banHashSecretSet } from "@/lib/moderation/ban-hash";
import { sendEmail, isEmailConfigured } from "@/lib/email/send";
import { baselessNoticeEmail } from "@/lib/moderation/takedown-email";
import { refuseCrossSite } from "@/lib/origin-guard";

export const runtime = "nodejs";

// Policy item 4: the Creator marks a notice as clearly baseless (a warning the
// first time, then the sender's notices are not handled for a period), or lifts a
// suspension early. The sender is recognised by a keyed hash of their email
// (BAN_HASH_SECRET); the email itself is never stored with the record.
//   record { notice_id, reason, member_id?, note? }   reason: own_or_allowed_material |
//          repeated_rejected_claim | harassment | demand_for_money_or_data | other
//   lift   { record_id }
// The list is read in the panel with list_notifier_misuse().
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REASONS = ["own_or_allowed_material", "repeated_rejected_claim", "harassment", "demand_for_money_or_data", "other"];
const id = (v: unknown) => (typeof v === "string" && UUID.test(v) ? v : null);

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

  if (action === "lift") {
    const r = id(b.record_id);
    if (!r) return NextResponse.json({ error: "Bad request." }, { status: 400 });
    const { error } = await svc.rpc("lift_notifier_suspension", { p_staff: user.id, p_record: r });
    if (error) return NextResponse.json({ error: error.code === "22023" ? error.message : "Could not save." }, { status: error.code === "22023" ? 409 : 500 });
    return NextResponse.json({ ok: true });
  }
  if (action !== "record") return NextResponse.json({ error: "Bad request." }, { status: 400 });

  const noticeId = id(b.notice_id);
  const reason = typeof b.reason === "string" && REASONS.includes(b.reason) ? b.reason : null;
  const member = b.member_id == null || b.member_id === "" ? null : id(b.member_id);
  const note = typeof b.note === "string" && b.note.trim() ? b.note.trim().slice(0, 1000) : null;
  if (!noticeId || !reason || (b.member_id && !member)) return NextResponse.json({ error: "Bad request." }, { status: 400 });
  if (!banHashSecretSet()) {
    return NextResponse.json({ error: "BAN_HASH_SECRET is not set on the server, so the sender cannot be recognised. Set it first." }, { status: 503 });
  }
  const { data: notice } = await svc.from("takedown_notices").select("claimant_email, infringing_url, sender_details_erased_at").eq("id", noticeId).maybeSingle();
  if (!notice || notice.sender_details_erased_at) return NextResponse.json({ error: "No such notice, or its sender details were already erased." }, { status: 409 });
  const method = await banHashMethod(svc);
  const hash = method ? banHash(notice.claimant_email as string, method) : null;
  if (!hash) return NextResponse.json({ error: "Could not make the sender identifier (check ban_email_hash_method)." }, { status: 500 });

  const { data, error } = await svc.rpc("record_baseless_notice", {
    p_staff: user.id, p_notice: noticeId, p_reason: reason, p_email_hash: hash, p_hash_method: method, p_member: member, p_note: note,
  });
  if (error) {
    if (error.code === "22023" || error.code === "23505") return NextResponse.json({ error: error.message }, { status: 409 });
    if (error.code === "42501") return NextResponse.json({ error: "Not allowed." }, { status: 403 });
    console.error("notifier-misuse record failed:", error.message);
    return NextResponse.json({ error: "Could not save. Please try again." }, { status: 500 });
  }
  const result = data as { action: string; suspended_until: string | null };
  // Tell the sender (the decision is saved even if the email fails; the panel says so).
  let emailed = false;
  if (isEmailConfigured()) {
    const mail = baselessNoticeEmail(result.action, notice.infringing_url as string, result.suspended_until);
    emailed = await sendEmail(notice.claimant_email as string, mail.subject, mail.text);
  }
  return NextResponse.json({ ok: true, result, emailed });
}
