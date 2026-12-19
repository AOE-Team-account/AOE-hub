import { createServiceRoleClient } from "@/lib/supabase/service";
import { getR2Object } from "@/lib/storage/r2";

export const runtime = "nodejs";

export async function GET(_request: Request, { params }: { params: Promise<{ userId: string }> }) {
  const { userId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(userId)) return new Response("Not found", { status: 404 });
  const { data } = await createServiceRoleClient()
    .from("profiles")
    .select("avatar_ring_path, account_status")
    .eq("id", userId)
    .maybeSingle();
  if (!data?.avatar_ring_path || data.account_status !== "active") return new Response("Not found", { status: 404 });
  try {
    const obj = await getR2Object(data.avatar_ring_path as string);
    if (!obj.Body) return new Response("Not found", { status: 404 });
    const body = (obj.Body as unknown as { transformToWebStream: () => ReadableStream }).transformToWebStream();
    return new Response(body, {
      headers: {
        "content-type": "image/webp",
        "cache-control": "public, max-age=86400",
        "x-content-type-options": "nosniff",
      },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}
