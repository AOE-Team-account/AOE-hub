import type { UiKey } from "./strings";

// Picks the "one" wording for a count of exactly 1 (English: "1 view"), and the
// usual wording otherwise. Chinese has no plural forms, so both keys read the same there.
export function pluralKey(n: number | string, one: UiKey, other: UiKey): UiKey {
  const value = typeof n === "string" ? Number(n.replace(/[^0-9.-]/g, "")) : n;
  return value === 1 ? one : other;
}
