import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { deleteFromR2 } from "@/lib/storage/r2";
import { refuseCrossSite } from "@/lib/origin-guard";

export const runtime = "nodejs";

// A reviewer, having looked at a reported profile picture (or custom avatar ring),
// removes it. The database function checks the reviewer's role, refuses self-review,
// closes the report and sends the member the notice; this route deletes stored files.
export async function POST(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;
  const body = (await request.json().catch(() => ({}))) as { userId?: string; reportId?: string };
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!body.userId || !body.reportId || !uuid.test(body.userId) || !uuid.test(body.reportId)) {
    return NextResponse.json({ error: "Bad request." }, { status: 400 });
  }
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  const { data: oldPaths, error } = await supabase.rpc("remove_profile_picture", { p_user_id: body.userId, p_report_id: body.reportId });
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  if (typeof oldPaths === "string" && oldPaths) {
    for (const p of oldPaths.split("|").filter(Boolean)) {
      try { await deleteFromR2(p); } catch (err) { console.error("Could not delete removed media:", err); }
    }
  }
  return NextResponse.json({ ok: true });
}
