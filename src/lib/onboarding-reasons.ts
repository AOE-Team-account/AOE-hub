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

export const SITUATIONS = ["homeschooling", "in-school", "unschooling", "want-to-know-more", "new-way-of-learning", "other"] as const;
export type Situation = (typeof SITUATIONS)[number];

export const REFERRALS = ["friend", "web-search", "social-media", "youtube", "other", "unspecified"] as const;
export type Referral = (typeof REFERRALS)[number];

/** Maps a member's saved profile row back into onboarding form selections. */
export function parseSavedOnboarding(row: {
  onboarding_experience?: string | null;
  onboarding_reason?: string | readonly string[] | null;
  referral_source?: string | null;
  onboarded_at?: string | null;
} | null | undefined): {
  situation: Situation | null;
  reasons: Reason[];
  referral: Referral | null;
} {
  if (!row) return { situation: null, reasons: [], referral: null };
  const situation = typeof row.onboarding_experience === "string" && (SITUATIONS as readonly string[]).includes(row.onboarding_experience)
    ? (row.onboarding_experience as Situation)
    : null;
  const reasons = parseReasons(row.onboarding_reason);
  let referral: Referral | null = null;
  if (typeof row.referral_source === "string" && (REFERRALS as readonly string[]).includes(row.referral_source)) {
    referral = row.referral_source as Referral;
  } else if (row.onboarded_at) {
    // "Prefer not to say" is stored as null in referral_source once onboarded.
    referral = "unspecified";
  }
  return { situation, reasons, referral };
}
