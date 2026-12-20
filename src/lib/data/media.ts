import { createClient } from "@/lib/supabase/server";
import { cleanPlacement, type MediaRef } from "@/lib/media";

// The preview pictures and videos of a set of posts. Row-level security keeps
// anything that has not passed the check (or whose post is hidden) out.
export async function mediaFor(ownerType: "file" | "experience", ownerIds: string[]): Promise<Record<string, MediaRef[]>> {
  if (ownerIds.length === 0) return {};
  const supabase = await createClient();
  const { data } = await supabase
    .from("post_media")
    .select("id, owner_id, kind, placement, sort_order")
    .eq("owner_type", ownerType)
    .eq("scan_status", "clean")
    .in("owner_id", ownerIds)
    .order("sort_order");
  const out: Record<string, MediaRef[]> = {};
  for (const r of (data ?? []) as { id: string; owner_id: string; kind: "image" | "video"; placement?: string | null }[]) {
    (out[r.owner_id] ??= []).push({ id: r.id, kind: r.kind, placement: cleanPlacement(r.placement) });
  }
  return out;
}

/** True if this post/file has preview pictures or videos currently waiting on virus scanning. */
export async function hasPendingMedia(ownerType: "file" | "experience", ownerId: string): Promise<boolean> {
  const { createServiceRoleClient } = await import("@/lib/supabase/service");
  const svc = createServiceRoleClient();
  const { data } = await svc
    .from("post_media")
    .select("id")
    .eq("owner_type", ownerType)
    .eq("owner_id", ownerId)
    .eq("scan_status", "pending")
    .limit(1);
  return (data ?? []).length > 0;
}
