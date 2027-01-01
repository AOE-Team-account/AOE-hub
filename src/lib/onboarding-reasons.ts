// "What brought you here?" (onboarding question 2) can have more than one answer.
// Old data stays readable: an old row holds one plain value, which counts as a list of one.

export const REASONS = ["curriculum", "community", "philosophy", "other", "notsure"] as const;
export type Reason = (typeof REASONS)[number];

/** Reads an answer from an array, a comma list ("curriculum,community") or the old single value. Unknown words are dropped. */
export function parseReasons(value: string | readonly string[] | null | undefined): Reason[] {
  const parts = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
  const out: Reason[] = [];
  for (const p of parts) {
    const v = String(p).trim() as Reason;
    if ((REASONS as readonly string[]).includes(v) && !out.includes(v)) out.push(v);
  }
  return out;
}

/** Clicking one option: "Not sure yet" stands alone, and any real answer removes it. */
export function toggleReason(current: readonly Reason[], clicked: Reason): Reason[] {
  if (clicked === "notsure") return current.includes("notsure") ? [] : ["notsure"];
  const without = current.filter((r) => r !== "notsure");
  return without.includes(clicked) ? without.filter((r) => r !== clicked) : [...without, clicked];
}

/** What goes into profiles.onboarding_reason: every chosen answer, as a list (the column is text[] since migration 32).
 *  When nothing real was picked, the list is just ["notsure"]. */
export function reasonForColumn(picked: readonly Reason[]): Reason[] {
  const real = picked.filter((r) => r !== "notsure");
  return real.length > 0 ? [...real] : ["notsure"];
}
