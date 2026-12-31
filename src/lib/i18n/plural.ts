import type { UiKey } from "./strings";

// Picks the "one" wording for a count of exactly 1 (English: "1 view"), and the
// usual wording otherwise. Chinese has no plural forms, so both keys read the same there.
export function pluralKey(n: number | string, one: UiKey, other: UiKey): UiKey {
  const value = typeof n === "string" ? Number(n.replace(/[^0-9.-]/g, "")) : n;
  return value === 1 ? one : other;
}

/** Card line "{views} views · {replies} replies", with singular forms for 1 view and 1 reply. */
export function viewsRepliesKey(views: number, replies: number): UiKey {
  const oneView = Number(views) === 1;
  const oneReply = Number(replies) === 1;
  if (oneView && oneReply) return "exp.viewsRepliesOneBoth";
  if (oneView) return "exp.viewsRepliesOneView";
  if (oneReply) return "exp.viewsRepliesOneReply";
  return "exp.viewsReplies";
}
