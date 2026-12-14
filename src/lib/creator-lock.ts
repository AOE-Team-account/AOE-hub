import { createClient } from "@/lib/supabase/client";

// The Creator panel locks itself after 30 minutes without use (private.creator_unlocked, migration 39 keeps
// the 30 minutes). A call made after that fails with "Only the Creator can do this." (database functions) or
// "Unlock the Creator panel first." (server routes), which looks like a permission problem. This helper tells
// the two apart: it only calls a failure "locked" when the signed-in person IS the Creator and the panel is
// no longer unlocked (creator_status). The panel then shows one clear message with an Unlock button
// (CreatorLockedBanner) instead of a red error. A Watcher, who is not the Creator, never gets this message.
export const CREATOR_LOCKED_EVENT = "aoe-creator-locked";

const LOOKS_LOCKED = /Unlock the Creator panel|Only the Creator|Creator panel is locked/i;

/** True when the failure looks like a locked panel (database or server text, or an HTTP 403 from our own routes). */
export function looksCreatorLocked(raw: unknown, status?: number): boolean {
  const text = typeof raw === "string" ? raw : raw && typeof raw === "object" && "message" in raw ? String((raw as { message: unknown }).message ?? "") : "";
  return status === 403 || LOOKS_LOCKED.test(text);
}

/**
 * Call this with the failure of any Creator action. Returns true when the panel has locked (the banner is
 * shown and the caller should stop without showing its own error), false for any other failure.
 */
export async function creatorLocked(raw: unknown, status?: number): Promise<boolean> {
  if (!looksCreatorLocked(raw, status)) return false;
  try {
    const { data } = await createClient().rpc("creator_status");
    const s = data as { is_creator?: boolean; unlocked?: boolean } | null;
    if (s?.is_creator === true && s.unlocked === false) {
      window.dispatchEvent(new Event(CREATOR_LOCKED_EVENT));
      return true;
    }
  } catch {
    // Could not ask: fall through and let the caller show its normal error.
  }
  return false;
}
