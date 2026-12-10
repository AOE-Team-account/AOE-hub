import { NextResponse } from "next/server";
import { requireCreator } from "@/lib/ai/server/creator-guard";
import { createClient } from "@/lib/supabase/server";
import { cleanNote, isPlausibleEmail, normalizeEmail } from "@/lib/blocked-emails";

export const runtime = "nodejs";

// The Creator panel's "Block list" card: see, add and remove blocked sign-up emails.
// Every call first checks, fresh, that the caller is the Creator with an unlocked panel
// (requireCreator). The reads and writes then use the caller's own session, so the
// database's Row Level Security (only the Creator) is a second lock. Emails are
// validated and normalized (trim + lowercase) here, and the database CHECK repeats it.
export async function GET() {
  const guard = await requireCreator();
  if (!guard.ok) return guard.response;
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("blocked_emails")
    .select("id, email, note, added_at, added_by")
    .order("added_at", { ascending: false })
    .limit(5000);
  if (error) {
    console.error("blocked-emails list failed:", error.message);
    return NextResponse.json({ error: "Could not load the block list." }, { status: 500 });
  }
  return NextResponse.json({ items: data ?? [] });
}

export async function POST(request: Request) {
  const guard = await requireCreator();
  if (!guard.ok) return guard.response;
  const body = (await request.json().catch(() => ({}))) as { email?: unknown; note?: unknown };
  const email = normalizeEmail(body.email);
  if (!isPlausibleEmail(email)) return NextResponse.json({ error: "invalid_email" }, { status: 400 });
  const supabase = await createClient();
  const { error } = await supabase.from("blocked_emails").insert({ email, note: cleanNote(body.note), added_by: guard.userId });
  if (error) {
    if (error.code === "23505") return NextResponse.json({ error: "already_blocked" }, { status: 409 });
    if (error.code === "42501") return NextResponse.json({ error: "Not allowed." }, { status: 403 });
    console.error("blocked-emails add failed:", error.message);
    return NextResponse.json({ error: "Could not save. Please try again." }, { status: 500 });
  }
  return NextResponse.json({ ok: true, email });
}

export async function DELETE(request: Request) {
  const guard = await requireCreator();
  if (!guard.ok) return guard.response;
  const body = (await request.json().catch(() => ({}))) as { email?: unknown };
  const email = normalizeEmail(body.email);
  if (!isPlausibleEmail(email)) return NextResponse.json({ error: "invalid_email" }, { status: 400 });
  const supabase = await createClient();
  const { error } = await supabase.from("blocked_emails").delete().eq("email", email);
  if (error) {
    if (error.code === "42501") return NextResponse.json({ error: "Not allowed." }, { status: 403 });
    console.error("blocked-emails remove failed:", error.message);
    return NextResponse.json({ error: "Could not remove. Please try again." }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
