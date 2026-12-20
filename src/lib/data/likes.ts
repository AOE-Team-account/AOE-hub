import { createClient } from "@/lib/supabase/server";

export type LikeTargetType = "experience-post" | "file";

/** Returns whether the currently signed-in viewer has liked this item. */
export async function getUserLiked(targetType: LikeTargetType, targetId: string): Promise<boolean> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return false;
  const { data } = await supabase
    .from("likes")
    .select("id")
    .eq("user_id", user.id)
    .eq("target_type", targetType)
    .eq("target_id", targetId)
    .maybeSingle();
  return Boolean(data);
}
