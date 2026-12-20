import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { rateLimitedShared } from "@/lib/ai/server/rate-limit";
import { refuseCrossSite } from "@/lib/origin-guard";

export const runtime = "nodejs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type LikeTargetType = "experience-post" | "file";

function parseTarget(rawType: unknown, rawId: unknown): { targetType: LikeTargetType; targetId: string } | null {
  const targetType = rawType === "experience-post" || rawType === "file" ? rawType : null;
  const targetId = typeof rawId === "string" && UUID.test(rawId) ? rawId : null;
  if (!targetType || !targetId) return null;
  return { targetType, targetId };
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const parsed = parseTarget(url.searchParams.get("targetType"), url.searchParams.get("targetId"));
  if (!parsed) return NextResponse.json({ error: "Bad request." }, { status: 400 });

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const table = parsed.targetType === "file" ? "file_posts" : "experience_posts";
  const [{ data: item }, likeRes] = await Promise.all([
    supabase.from(table).select("likes_count").eq("id", parsed.targetId).maybeSingle(),
    user
      ? supabase.from("likes").select("id").eq("user_id", user.id).eq("target_type", parsed.targetType).eq("target_id", parsed.targetId).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  return NextResponse.json({
    liked: Boolean(likeRes.data),
    likesCount: Number((item as { likes_count?: number } | null)?.likes_count ?? 0),
  });
}

export async function POST(request: Request) {
  const cross = refuseCrossSite(request);
  if (cross) return cross;

  const body = (await request.json().catch(() => ({}))) as { targetType?: unknown; targetId?: unknown };
  const parsed = parseTarget(body.targetType, body.targetId);
  if (!parsed) return NextResponse.json({ error: "Bad request." }, { status: 400 });

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });

  if (await rateLimitedShared(`like:${user.id}`, 120, 60_000)) {
    return NextResponse.json({ error: "Too many requests." }, { status: 429 });
  }

  const table = parsed.targetType === "file" ? "file_posts" : "experience_posts";
  const { data: targetRow } = await supabase
    .from(table)
    .select("id, likes_count")
    .eq("id", parsed.targetId)
    .is("deleted_at", null)
    .maybeSingle();
  if (!targetRow) return NextResponse.json({ error: "Not found." }, { status: 404 });

  const { data: existing } = await supabase
    .from("likes")
    .select("id")
    .eq("user_id", user.id)
    .eq("target_type", parsed.targetType)
    .eq("target_id", parsed.targetId)
    .maybeSingle();

  let liked = false;
  if (existing) {
    const { error } = await supabase
      .from("likes")
      .delete()
      .eq("user_id", user.id)
      .eq("target_type", parsed.targetType)
      .eq("target_id", parsed.targetId);
    if (error) return NextResponse.json({ error: "Could not update like." }, { status: 500 });
    liked = false;
  } else {
    const { error } = await supabase
      .from("likes")
      .insert({ user_id: user.id, target_type: parsed.targetType, target_id: parsed.targetId });
    if (error && error.code !== "23505") {
      return NextResponse.json({ error: "Could not save like." }, { status: 500 });
    }
    liked = true;
  }

  const { data: updated } = await supabase
    .from(table)
    .select("likes_count")
    .eq("id", parsed.targetId)
    .maybeSingle();

  const likesCount = Number(
    (updated as { likes_count?: number } | null)?.likes_count ??
      Math.max(0, Number((targetRow as { likes_count?: number }).likes_count ?? 0) + (liked ? 1 : -1))
  );

  return NextResponse.json({ liked, likesCount });
}
