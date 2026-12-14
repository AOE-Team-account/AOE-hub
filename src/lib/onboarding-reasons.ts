// "What brought you here?" (onboarding question 2) can have more than one answer.
// Old data stays readable: an old row holds one plain value, which counts as a list of one.

export const REASONS = ["curriculum", "community", "philosophy", "notsure"] as const;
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

/** What goes into profiles.onboarding_reason today. That column only accepts ONE of the four words (a database
 *  check), so the first real answer is kept, or "notsure" when nothing was picked. When the column is widened
 *  (see the report), return picked.join(",") here instead and nothing else has to change. */
export function reasonForColumn(picked: readonly Reason[]): Reason {
  return picked.find((r) => r !== "notsure") ?? "notsure";
}
