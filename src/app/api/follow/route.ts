import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { refuseCrossSite } from "@/lib/origin-guard";
import { rateLimitedShared } from "@/lib/ai/server/rate-limit";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const targetUserId = searchParams.get("userId") ?? "";
  if (!UUID_RE.test(targetUserId)) return NextResponse.json({ following: false });
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user || user.id === targetUserId) return NextResponse.json({ following: false });
  const { data } = await supabase
    .from("follows")
    .select("followee_id")
    .eq("follower_id", user.id)
    .eq("followee_id", targetUserId)
    .maybeSingle();
  return NextResponse.json({ following: Boolean(data) });
}

export async function POST(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  if (await rateLimitedShared(`follow:${user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "Too many requests. Please slow down.", code: "rate-limit" }, { status: 429 });
  }
  const body = (await request.json().catch(() => ({}))) as { userId?: string };
  if (!body.userId || !UUID_RE.test(body.userId)) return NextResponse.json({ error: "Invalid user." }, { status: 400 });
  if (body.userId === user.id) {
    return NextResponse.json({ error: "You cannot follow yourself.", code: "self-follow" }, { status: 400 });
  }
  const { error } = await supabase.from("follows").upsert(
    { follower_id: user.id, followee_id: body.userId },
    { onConflict: "follower_id,followee_id", ignoreDuplicates: true }
  );
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  return NextResponse.json({ ok: true, following: true });
}

export async function DELETE(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  if (await rateLimitedShared(`follow:${user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "Too many requests. Please slow down.", code: "rate-limit" }, { status: 429 });
  }
  const body = (await request.json().catch(() => ({}))) as { userId?: string };
  if (!body.userId || !UUID_RE.test(body.userId)) return NextResponse.json({ error: "Invalid user." }, { status: 400 });
  const { error } = await supabase
    .from("follows")
    .delete()
    .eq("follower_id", user.id)
    .eq("followee_id", body.userId);
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  return NextResponse.json({ ok: true, following: false });
}
