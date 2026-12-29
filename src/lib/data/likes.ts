import { createClient } from "@/lib/supabase/server";
import { getViewerId } from "@/lib/auth/viewer";

export type LikeTargetType = "experience-post" | "file";

/** Returns whether the currently signed-in viewer has liked this item. */
export async function getUserLiked(targetType: LikeTargetType, targetId: string): Promise<boolean> {
  const supabase = await createClient();
  const userId = await getViewerId(supabase);
  if (!userId) return false;
  const { data } = await supabase
    .from("likes")
    .select("id")
    .eq("user_id", userId)
    .eq("target_type", targetType)
    .eq("target_id", targetId)
    .maybeSingle();
  return Boolean(data);
}
