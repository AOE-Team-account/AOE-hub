import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { rateLimitedShared } from "@/lib/ai/server/rate-limit";
import { refuseCrossSite } from "@/lib/origin-guard";

export const runtime = "nodejs";

// Policy item 3: a signed-in member sends a counter-notice (17 U.S.C. 512(g)(3))
// about their own item that was removed after a copyright notice. The database
// checks that the item is theirs and removed, fixes the restore window (10-14
// business days from now, hub settings) and tells the Creator without personal
// details. The personal details are forwarded only to the notice sender, by the
// Creator (POST /api/moderation/takedown-cases, action "forward").
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export async function POST(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  if (await rateLimitedShared(`counter-notice:${user.id}`, 5, 60 * 60_000)) {
    return NextResponse.json({ error: "Please try again in a little while." }, { status: 429 });
  }
  const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const noticeId = typeof b.notice_id === "string" && UUID.test(b.notice_id) ? b.notice_id : null;
  const fields = {
    p_full_name: str(b.full_name, 200),
    p_postal_address: str(b.postal_address, 500),
    p_phone: str(b.phone, 40),
    p_email: str(b.email, 200),
    p_material_description: str(b.material_description, 2000),
    p_explanation: str(b.explanation, 3000) || null,
    p_signature: str(b.signature, 200),
  };
  const yes = (v: unknown) => v === true;
  if (!noticeId || fields.p_full_name.length < 2 || fields.p_postal_address.length < 5 || fields.p_phone.length < 5
      || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fields.p_email) || fields.p_material_description.length < 10
      || fields.p_signature.length < 2) {
    return NextResponse.json({ error: "Please fill in every required field." }, { status: 400 });
  }
  if (!yes(b.good_faith) || !yes(b.jurisdiction) || !yes(b.accepts_service)) {
    return NextResponse.json({ error: "Please confirm all three statements." }, { status: 400 });
  }
  const svc = createServiceRoleClient();
  const { data, error } = await svc.rpc("file_counter_notice", {
    p_user: user.id, p_notice: noticeId, ...fields,
    p_good_faith: true, p_jurisdiction: true, p_accepts_service: true,
  });
  if (error) {
    if (error.code === "22023" || error.code === "23505") return NextResponse.json({ error: error.message }, { status: 409 });
    if (error.code === "42501") return NextResponse.json({ error: "You can only send a counter-notice about your own item." }, { status: 403 });
    console.error("counter-notice failed:", error.message);
    return NextResponse.json({ error: "Could not send. Please try again." }, { status: 500 });
  }
  return NextResponse.json({ ok: true, result: data });
}
