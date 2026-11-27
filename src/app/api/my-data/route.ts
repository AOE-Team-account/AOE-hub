import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { rateLimitedShared } from "@/lib/ai/server/rate-limit";

export const runtime = "nodejs";

// "Download my data": a file of everything the hub holds about the signed-in
// member. Made when asked; nothing is stored. Only the member's own session
// can read it (the database function uses auth.uid()).
export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  if (await rateLimitedShared(`mydata:${user.id}`, 5, 60 * 60_000)) return NextResponse.json({ error: "Please try again in a little while." }, { status: 429 });
  const { data, error } = await supabase.rpc("export_my_data");
  if (error) return NextResponse.json({ error: "Could not put your data together. Please try again." }, { status: 500 });
  // "I agree" records (policy item 1): the member's own rows only (row-level security).
  const { data: consent, error: consentError } = await supabase
    .from("consent_records")
    .select("terms_version, copyright_version, accepted_at, method, ui_language")
    .order("accepted_at");
  if (consentError) return NextResponse.json({ error: "Could not put your data together. Please try again." }, { status: 500 });
  // Copyright strikes (policy item 2): own rows, without staff-only columns.
  const { data: strikes, error: strikeError } = await supabase
    .from("copyright_strikes")
    .select("notice_id, target_type, target_id, created_at, cleared_at, cleared_reason, account_closed_at")
    .order("created_at");
  if (strikeError) return NextResponse.json({ error: "Could not put your data together. Please try again." }, { status: 500 });
  const out = { ...(data as Record<string, unknown>), consent_records: consent ?? [], copyright_strikes: strikes ?? [] };
  const day = new Date().toISOString().slice(0, 10);
  return new NextResponse(JSON.stringify(out, null, 2), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="aoehub-my-data-${day}.json"`,
      "cache-control": "no-store",
    },
  });
}
