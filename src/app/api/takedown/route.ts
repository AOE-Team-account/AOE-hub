import { NextResponse } from "next/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { rateLimitedShared } from "@/lib/ai/server/rate-limit";
import { clientIp } from "@/lib/client-ip";
import { turnstileRequired, verifyTurnstile } from "@/lib/turnstile-verify";
import { banHash, banHashMethod, banHashSecretSet } from "@/lib/moderation/ban-hash";

export const runtime = "nodejs";

// A formal copyright takedown notice. Anyone may send one, signed in or not.
// It is stored whole, and, when the address points at a post, file or comment
// of the hub, a report is opened so the right reviewers see it first.
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export async function POST(request: Request) {
  const ip = clientIp(request);
  const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  // The "are you a person?" check first (AOE-SEC-17), once Turnstile is set up, so a bot
  // can't use up the allowance below.
  if (!(await verifyTurnstile(b.captchaToken, ip ?? undefined))) return NextResponse.json({ error: "Please complete the check and try again.", code: "captcha" }, { status: 400 });
  // Per address. With no known address, one shared allowance (AOE-SEC-04): 20 an hour, or
  // 100 an hour when every notice has passed Turnstile (AOE-SEC-29: a legal form should
  // not be easy for one stranger to block for everyone).
  const limited = ip
    ? await rateLimitedShared(`takedown:${ip}`, 5, 60 * 60_000)
    : await rateLimitedShared(turnstileRequired ? "takedown:noip-checked" : "takedown:noip", turnstileRequired ? 100 : 20, 60 * 60_000);
  if (limited) return NextResponse.json({ error: "Too many notices from this connection. Please try again later.", code: "slow" }, { status: 429 });
  const name = text(b.name, 200);
  const email = text(b.email, 200);
  const address = text(b.address, 500);
  const rightsHolder = text(b.rightsHolder, 200);
  const original = text(b.original, 2000);
  const url = text(b.url, 500);
  const signature = text(b.signature, 200);
  if (name.length < 2 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || original.length < 10 || url.length < 5 || signature.length < 2 || b.goodFaith !== true || b.accurate !== true) {
    return NextResponse.json({ error: "Please fill in every required part.", code: "invalid" }, { status: 400 });
  }

  // Which item of the hub does the address point at?
  let targetType: "file" | "experience-post" | "comment" | null = null;
  let targetId: string | null = null;
  try {
    const u = new URL(url.startsWith("http") ? url : `https://${url}`);
    const id = u.pathname.match(UUID)?.[0] ?? null;
    if (id && u.pathname.startsWith("/files/")) { targetType = "file"; targetId = id; }
    else if (id && u.pathname.startsWith("/experience/")) { targetType = "experience-post"; targetId = id; }
  } catch { /* an address that is not a web address is still kept */ }

  const svc = createServiceRoleClient();
  if (targetType && targetId) {
    const table = targetType === "file" ? "file_posts" : "experience_posts";
    const { data: exists } = await svc.from(table).select("id").eq("id", targetId).maybeSingle();
    if (!exists) { targetType = null; targetId = null; }
  }

  // Policy item 4: a sender suspended for clearly baseless notices. Their notice is
  // still stored (a complete US notice may still be acted on), but it is flagged and
  // opens no report. Without BAN_HASH_SECRET the check is skipped (logged).
  let senderSuspended = false;
  if (banHashSecretSet()) {
    const method = await banHashMethod(svc);
    const hash = method ? banHash(email, method) : null;
    if (hash) {
      const { data: status } = await svc.rpc("notice_sender_status", { p_email_hash: hash, p_hash_method: method });
      senderSuspended = (status as { suspended?: boolean } | null)?.suspended === true;
    }
  } else {
    console.error("takedown: BAN_HASH_SECRET is not set; suspended notice senders are not recognised.");
  }

  const { data: notice, error } = await svc.from("takedown_notices").insert({
    sender_suspended: senderSuspended,
    claimant_name: name, claimant_email: email, claimant_address: address || null, rights_holder: rightsHolder || null,
    original_work: original, infringing_url: url, target_type: targetType, target_id: targetId,
    good_faith: true, accuracy_statement: true, signature,
  }).select("id").single();
  if (error || !notice) {
    console.error("Takedown notice not saved:", error?.message);
    return NextResponse.json({ error: "Could not save the notice. Please try again." }, { status: 500 });
  }

  if (targetType && targetId && !senderSuspended) {
    const { data: report } = await svc.from("reports").insert({
      target_type: targetType, target_id: targetId, reason: "copyright",
      details: `Formal copyright notice from ${name}. Original work: ${original.slice(0, 300)}`,
      takedown_id: notice.id, urgent: false,
    }).select("id").single();
    if (report) await svc.from("takedown_notices").update({ report_id: report.id }).eq("id", notice.id);
  }

  // The Creator is told either way (a notice that points nowhere still needs a person).
  const { data: creators } = await svc.from("user_roles").select("user_id").eq("role", "creator");
  if (creators?.length) {
    await svc.from("notifications").insert(creators.map((c) => ({
      user_id: c.user_id,
      body: senderSuspended
        ? "A takedown notice arrived from a sender whose notices are suspended. Act only if it is a complete US notice or urgent."
        : "A formal copyright takedown notice arrived. Open the Creator panel to see it.",
      kind: "takedown-notice", data: { notice_id: notice.id, sender_suspended: senderSuspended },
    })));
  }
  // Watchers handle cases too (migration 34/38), so they are told when a notice points at an item.
  if (targetType && targetId) {
    const { data: watchers } = await svc.from("user_roles").select("user_id").eq("role", "watcher");
    if (watchers?.length) {
      await svc.from("notifications").insert(watchers.map((w) => ({
        user_id: w.user_id,
        body: "A formal copyright takedown notice arrived. Open the Watcher panel to see it under Copyright notices.",
        kind: "takedown-notice", data: { notice_id: notice.id, sender_suspended: senderSuspended },
      })));
    }
  }
  return NextResponse.json({ ok: true });
}
