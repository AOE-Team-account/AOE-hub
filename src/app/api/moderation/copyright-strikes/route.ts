import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { cleanEmail } from "@/lib/blocked-emails";
import { banHash, banHashMethod, banHashSecretSet } from "@/lib/moderation/ban-hash";
import { refuseCrossSite } from "@/lib/origin-guard";

export const runtime = "nodejs";

// Policy item 2: the Creator or a Watcher gives or clears a copyright strike; only the Creator
// closes an account for repeated (or deliberate) copyright infringement. Every write goes through the
// database's server-only functions; this route first checks, as the signed-in person, that the
// Creator panel is unlocked or a Watcher finished two-step sign-in (can_handle_takedown_cases) for
// add and clear, and that the Creator panel is unlocked (can_manage_copyright_strikes) for close.
// A Watcher can never change the strikes of staff or of themselves (migration 37). Closing needs the
// strike limit (or the "deliberate copying" reason) and stores only a keyed hash of
// the email (BAN_HASH_SECRET), so a new sign-up with it can be refused.
// Reading the queue and the strike list is done in the panel with the Creator-only
// functions copyright_strike_queue() and list_copyright_strikes().
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TARGETS = ["file", "experience-post", "comment"];
const CLEAR_REASONS = ["counter_notice_restore", "appeal_overturned", "notice_withdrawn", "staff_error"];
const CLOSE_REASONS = ["repeat_infringer", "deliberate_copying"];

type Body = {
  action?: unknown; user_id?: unknown; notice_id?: unknown; target_type?: unknown; target_id?: unknown;
  note?: unknown; strike_id?: unknown; reason?: unknown; ban_ends_at?: unknown; block_email?: unknown;
};
const str = (v: unknown) => (typeof v === "string" ? v : "");
const optUuid = (v: unknown) => (v == null || v === "" ? null : typeof v === "string" && UUID.test(v) ? v : undefined);

export async function POST(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;
  const body = (await request.json().catch(() => ({}))) as Body;
  const action = str(body.action);
  if (!["add", "clear", "close"].includes(action)) return NextResponse.json({ error: "Bad request." }, { status: 400 });

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  const { data: allowed } = await supabase.rpc(action === "close" ? "can_manage_copyright_strikes" : "can_handle_takedown_cases");
  if (allowed !== true) return NextResponse.json({ error: "Unlock the Creator panel (or finish two-step sign-in as a Watcher) first." }, { status: 403 });

  const svc = createServiceRoleClient();
  let result: { data: unknown; error: { code?: string; message: string } | null };
  let blockEmail: string | null = null; // set when closing with "Also block this member's email"

  if (action === "add") {
    const userId = optUuid(body.user_id);
    const noticeId = optUuid(body.notice_id);
    const targetId = optUuid(body.target_id);
    const targetType = body.target_type == null || body.target_type === "" ? null : str(body.target_type);
    const note = body.note == null ? null : str(body.note).slice(0, 1000);
    if (!userId || noticeId === undefined || targetId === undefined || (targetType !== null && !TARGETS.includes(targetType))) {
      return NextResponse.json({ error: "Bad request." }, { status: 400 });
    }
    result = await svc.rpc("add_copyright_strike", {
      p_staff: user.id, p_user: userId, p_notice_id: noticeId, p_target_type: targetType, p_target_id: targetId, p_note: note,
    });
  } else if (action === "clear") {
    const strikeId = optUuid(body.strike_id);
    const reason = str(body.reason);
    if (!strikeId || !CLEAR_REASONS.includes(reason)) return NextResponse.json({ error: "Bad request." }, { status: 400 });
    result = await svc.rpc("clear_copyright_strike", { p_staff: user.id, p_strike_id: strikeId, p_reason: reason });
  } else {
    const userId = optUuid(body.user_id);
    const reason = str(body.reason);
    const endsRaw = body.ban_ends_at == null || body.ban_ends_at === "" ? null : str(body.ban_ends_at);
    const endsAt = endsRaw === null ? null : new Date(endsRaw);
    if (!userId || !CLOSE_REASONS.includes(reason) || (endsAt !== null && Number.isNaN(endsAt.getTime()))) {
      return NextResponse.json({ error: "Bad request." }, { status: 400 });
    }
    if (!banHashSecretSet()) {
      return NextResponse.json({ error: "BAN_HASH_SECRET is not set on the server, so a closed account could sign up again. Set it first." }, { status: 503 });
    }
    const method = await banHashMethod(svc);
    const { data: target } = await svc.auth.admin.getUserById(userId);
    const email = target?.user?.email ?? "";
    const hash = method && email ? banHash(email, method) : null;
    if (!hash) return NextResponse.json({ error: "Could not make the banned-email identifier (check ban_email_hash_method)." }, { status: 500 });
    result = await svc.rpc("close_account_for_infringement", {
      p_staff: user.id, p_user: userId, p_reason: reason, p_email_hash: hash, p_hash_method: method, p_ban_ends_at: endsAt?.toISOString() ?? null,
    });
    if (body.block_email === true) blockEmail = cleanEmail(email) || null;
  }

  if (result.error) {
    if (result.error.code === "22023") return NextResponse.json({ error: result.error.message }, { status: 409 });
    if (result.error.code === "42501") return NextResponse.json({ error: /^Only the Creator/.test(result.error.message) ? result.error.message : "Not allowed." }, { status: 403 });
    console.error(`copyright-strikes ${action} failed:`, result.error.message);
    return NextResponse.json({ error: "Could not save. Please try again." }, { status: 500 });
  }
  // Optional: after a successful close, also put the member's email on the Creator's block
  // list (the same Creator-only check above already passed). An email that is already on
  // the list is fine. A failure here is reported, but the account IS closed.
  if (blockEmail) {
    // The database trigger sets the match key; an address that is already blocked (unique key) is fine.
    const { error: blockError } = await svc.from("blocked_emails").insert(
      { email: blockEmail, note: "Account closed for copyright infringement", added_by: user.id },
    );
    if (blockError && blockError.code !== "23505") {
      console.error("copyright-strikes close: could not add the email to the block list:", blockError.message);
      return NextResponse.json({ ok: true, result: result.data ?? null, block_failed: true });
    }
  }
  return NextResponse.json({ ok: true, result: result.data ?? null, blocked: blockEmail !== null });
}
