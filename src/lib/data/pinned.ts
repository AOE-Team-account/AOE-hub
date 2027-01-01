import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import { rotatePinned } from "@/lib/pins/rotate";

const FETCH = 30; // read up to 30 pins, then show 3 of them (rotating every 4 hours)

// Shared within one server render: the pinned box and the feed use the same selection.
export const loadVerifiedPins = cache(async (board: "file" | "post") => {
  const supabase = await createClient();
  const { data } = await supabase
    .from("verified_pins")
    .select("user_id, item_id, pinned_at")
    .eq("board", board)
    .order("pinned_at", { ascending: false })
    .limit(FETCH);
  const pins = data ?? [];
  const ids = pins.map((p) => p.item_id as string);
  const table = board === "file" ? "file_posts" : "experience_posts";
  const cols = board === "file" ? "id, title, description, author_id" : "id, title, body, author_id";
  const items = ids.length
    ? (((await supabase.from(table).select(cols).in("id", ids)).data ?? []) as unknown as Record<string, string | null>[])
    : [];
  const byId = new Map<string, Record<string, string | null>>(items.map((i) => [i.id as string, i]));
  // Two people can pin the same item; show that item only once.
  const shown = [...new Set(ids)]
    .map((id) => byId.get(id))
    .filter((i): i is Record<string, string | null> => Boolean(i));
  const picked = rotatePinned(shown);
  return { supabase, pins, items, shown, picked };
});

export async function shownPinnedPostIds(): Promise<string[]> {
  return (await loadVerifiedPins("post")).picked.map((i) => i.id as string);
}
