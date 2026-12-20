import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

export type TranslatedItemType = "experience-post" | "file" | "comment";

/**
 * After a member edits a post, file or comment, forget every saved machine
 * translation of it (all languages and fields), so fresh translations are made
 * from the new text. The source fingerprint already makes old rows unused; this
 * removes them for good. A failure is logged and never blocks the save.
 */
export async function invalidateTranslations(svc: SupabaseClient, itemType: TranslatedItemType, itemId: string): Promise<boolean> {
  const { error } = await svc.from("content_translations").delete().eq("item_type", itemType).eq("item_id", itemId);
  if (error) {
    console.error("Clearing old translations failed:", JSON.stringify({ itemType, code: error.code ?? null }));
    return false;
  }
  return true;
}
