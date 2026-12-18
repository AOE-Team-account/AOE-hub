import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { rateLimitedShared } from "@/lib/ai/server/rate-limit";
import { clientIp } from "@/lib/client-ip";
import { refuseCrossSite } from "@/lib/origin-guard";

export const runtime = "nodejs";

// Policy item 3: copyright appeals, open for 6 months from the decision (hub
// setting appeal_window_months; the database refuses late appeals).
//  * A signed-in member appeals a strike ({ subject: "strike", subject_id }) or a
//    removal ({ subject: "removal", subject_id: notice id }).
//  * The person who sent the notice appeals our decision with the one-time link
//    from the decision email ({ notice_id, token }); only the token's hash is stored.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;
  const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const message = typeof b.message === "string" ? b.message.trim() : "";
  if (message.length < 10 || message.length > 3000) {
    return NextResponse.json({ error: "Please explain in 10 to 3,000 characters." }, { status: 400 });
  }
  const svc = createServiceRoleClient();
  let res;
  if (typeof b.token === "string") {
    const noticeId = typeof b.notice_id === "string" && UUID.test(b.notice_id) ? b.notice_id : null;
    if (!noticeId || !/^[A-Za-z0-9_-]{32,100}$/.test(b.token)) return NextResponse.json({ error: "This appeal link is not valid." }, { status: 400 });
    // Only the address our own proxy wrote (CLIENT_IP_HEADER / cf-connecting-ip, or
    // TRUSTED_PROXY_COUNT), never the first X-Forwarded-For value a visitor can fake.
    // When it cannot be known, all such requests share one small allowance.
    const ip = clientIp(request) ?? "unknown";
    if (await rateLimitedShared(`sender-appeal:${ip}`, 10, 60 * 60_000)) {
      return NextResponse.json({ error: "Please try again in a little while." }, { status: 429 });
    }
    const hash = createHash("sha256").update(b.token).digest("hex");
    res = await svc.rpc("file_notice_sender_appeal", { p_notice: noticeId, p_token_hash: hash, p_message: message });
  } else {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
    const subject = b.subject === "strike" || b.subject === "removal" ? b.subject : null;
    const subjectId = typeof b.subject_id === "string" && UUID.test(b.subject_id) ? b.subject_id : null;
    if (!subject || !subjectId) return NextResponse.json({ error: "Bad request." }, { status: 400 });
    res = await svc.rpc("file_copyright_appeal", { p_user: user.id, p_subject: subject, p_subject_id: subjectId, p_message: message });
  }
  if (res.error) {
    if (res.error.code === "22023" || res.error.code === "23505") return NextResponse.json({ error: res.error.message }, { status: 409 });
    if (res.error.code === "42501") return NextResponse.json({ error: res.error.message }, { status: 403 });
    console.error("copyright-appeal failed:", res.error.message);
    return NextResponse.json({ error: "Could not send. Please try again." }, { status: 500 });
  }
  return NextResponse.json({ ok: true, result: res.data });
}
