import { NextResponse } from "next/server";
import { requireCreator } from "@/lib/ai/server/creator-guard";
import { createClient } from "@/lib/supabase/server";
import { refuseCrossSite } from "@/lib/origin-guard";
import { normalizeEmailForBlock, BLOCK_NOTE_MAX, cleanEmail, cleanNote, isPlausibleEmail, noteTooLong } from "@/lib/blocked-emails";

export const runtime = "nodejs";

/** Makes %, _ and backslash match themselves in a LIKE/ILIKE pattern. */
export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** Escapes backslashes and double quotes so the text is safe inside a double-quoted PostgREST filter value. */
export function pgQuotedPattern(likePattern: string): string {
  return likePattern.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

// The Creator panel's "Block list" card: see, search, add and remove blocked sign-up emails.
// Every call first refuses a request from another site (refuseCrossSite), then checks, fresh,
// that the caller is the Creator with an unlocked panel (requireCreator). The reads and writes
// then use the caller's own session, so the database's Row Level Security (only the Creator)
// is a second lock. The address is kept as typed (spaces at both ends removed); the database
// makes the match key (normalized_email) itself, so a client cannot choose it.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE_MAX = 100;

export async function GET(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;
  const guard = await requireCreator();
  if (!guard.ok) return guard.response;
  const url = new URL(request.url);
  const limit = Math.min(PAGE_MAX, Math.max(1, Math.floor(Number(url.searchParams.get("limit"))) || 50));
  const offset = Math.max(0, Math.floor(Number(url.searchParams.get("offset"))) || 0);
  // Search words: characters that mean something in a filter are dropped; LIKE wildcards (%, _, backslash)
  // are escaped so they match themselves (BL-32). The pattern is sent as a quoted PostgREST value.
  // Wildcards are escaped twice (LIKE, then the quoted PostgREST value). The JS match key
  // only adds a hint for aliases; the database made the stored key, so it may miss odd cases.
  const typed = (url.searchParams.get("q") ?? "").replace(/[,()"]/g, " ").trim().slice(0, 100);
  const q = pgQuotedPattern(escapeLike(typed));
  const qKey = normalizeEmailForBlock(typed);
  const qKeySafe = /[,()"]/.test(qKey) ? "" : pgQuotedPattern(escapeLike(qKey));
  const supabase = await createClient();
  let query = supabase
    .from("blocked_emails")
    .select("id, email, note, added_at, added_by", { count: "exact" })
    .order("added_at", { ascending: false })
    .order("id", { ascending: false })
    .range(offset, offset + limit - 1);
  if (q) {
    const parts = [`email.ilike."%${q}%"`, `note.ilike."%${q}%"`];
    // Also the match key, so "bad@gmail.com" finds a stored "b.ad+x@googlemail.com" (wildcards removed from the key).
    if (qKeySafe && qKey !== typed) parts.push(`normalized_email.ilike."%${qKeySafe}%"`);
    query = query.or(parts.join(","));
  }
  const { data, error, count } = await query;
  if (error) {
    console.error("blocked-emails list failed:", error.message);
    return NextResponse.json({ error: "Could not load the block list." }, { status: 500 });
  }
  return NextResponse.json({ items: data ?? [], total: count ?? 0, offset, limit });
}

export async function POST(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;
  const guard = await requireCreator();
  if (!guard.ok) return guard.response;
  const body = (await request.json().catch(() => ({}))) as { email?: unknown; note?: unknown };
  const email = cleanEmail(body.email);
  if (!isPlausibleEmail(email)) return NextResponse.json({ error: "invalid_email" }, { status: 400 });
  if (noteTooLong(body.note)) return NextResponse.json({ error: "note_too_long", max: BLOCK_NOTE_MAX }, { status: 400 });
  const supabase = await createClient();
  const { error } = await supabase.from("blocked_emails").insert({ email, note: cleanNote(body.note), added_by: guard.userId });
  if (error) {
    // 23505: the match key already exists (the same address, or one that matches it, is on the list).
    if (error.code === "23505") return NextResponse.json({ error: "already_blocked" }, { status: 409 });
    if (error.code === "42501") return NextResponse.json({ error: "Not allowed." }, { status: 403 });
    console.error("blocked-emails add failed:", error.message);
    return NextResponse.json({ error: "Could not save. Please try again." }, { status: 500 });
  }
  return NextResponse.json({ ok: true, email });
}

export async function DELETE(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;
  const guard = await requireCreator();
  if (!guard.ok) return guard.response;
  const body = (await request.json().catch(() => ({}))) as { id?: unknown };
  if (typeof body.id !== "string" || !UUID.test(body.id)) return NextResponse.json({ error: "invalid_id" }, { status: 400 });
  const supabase = await createClient();
  const { error } = await supabase.from("blocked_emails").delete().eq("id", body.id);
  if (error) {
    if (error.code === "42501") return NextResponse.json({ error: "Not allowed." }, { status: 403 });
    console.error("blocked-emails remove failed:", error.message);
    return NextResponse.json({ error: "Could not remove. Please try again." }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
