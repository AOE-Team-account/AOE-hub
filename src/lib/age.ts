// Neutral sign-up age screen (FTC COPPA guidance): the form asks for a birth
// month and year only. The age limit lives in ONE place (below) and is never
// shown to the visitor.

export const MIN_SIGNUP_AGE = 13;
export const AGE_GATE_COOKIE = "aoe_age_gate";
export const AGE_GATE_COOKIE_MAX_AGE_S = 60 * 60 * 24 * 365; // 1 year
/** How far back the year list goes (and the oldest birth year accepted). */
export const MAX_BIRTH_YEARS_BACK = 120;

/**
 * The age limit for a sign-up. `region` is reserved for a regional rule (for
 * example Quebec 14) once a reliable province source exists: none does today
 * (the geo file is country-only), so every visitor gets the same number.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function minSignupAge(region?: string | null): number {
  return MIN_SIGNUP_AGE;
}

export type Birth = { month: number; year: number };

/** A valid birth month (1-12) and year (up to 120 years back, not in the future), or null. */
export function parseBirth(month: unknown, year: unknown, now: Date = new Date()): Birth | null {
  const num = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" && /^[0-9]{1,4}$/.test(v) ? Number(v) : NaN);
  const m = num(month);
  const y = num(year);
  if (!Number.isInteger(m) || !Number.isInteger(y) || m < 1 || m > 12) return null;
  const ny = now.getUTCFullYear();
  if (y > ny || y < ny - MAX_BIRTH_YEARS_BACK) return null;
  if (y === ny && m > now.getUTCMonth() + 1) return null; // a future date
  return { month: m, year: y };
}

/** True when the person has reached the age limit: the whole birthday month counts. */
export function isOldEnough(birth: Birth | null, minAge: number, now: Date = new Date()): boolean {
  if (!birth) return false;
  return now.getUTCFullYear() * 12 + now.getUTCMonth() + 1 >= (birth.year + minAge) * 12 + birth.month;
}

/** Month and year in, yes/no out. Missing, invalid or future dates are a no. */
export function passesAgeScreen(month: unknown, year: unknown, minAge: number = minSignupAge(), now: Date = new Date()): boolean {
  return isOldEnough(parseBirth(month, year, now), minAge, now);
}

/** Birth month and year as the sign-up form stores them in the new user's metadata. */
export function passesAgeFromMetadata(meta: Record<string, unknown> | undefined, minAge: number = minSignupAge(), now: Date = new Date()): boolean {
  return passesAgeScreen(meta?.birth_month, meta?.birth_year, minAge, now);
}

/**
 * What the sign-up page's age check answers. `ok` lets the page go on; `setCookie`
 * says the refusal must also leave the one-year cookie. A cross-site request is
 * refused without a cookie (another site must not lock a visitor out).
 */
export function ageCheckDecision(
  input: { cookieHeader?: string | null; secFetchSite?: string | null; month?: unknown; year?: unknown },
  minAge: number = minSignupAge(),
  now: Date = new Date(),
): { ok: boolean; setCookie: boolean } {
  if (input.secFetchSite === "cross-site") return { ok: false, setCookie: false };
  if (input.cookieHeader?.split(/;\s*/).some((c) => c === `${AGE_GATE_COOKIE}=1`)) return { ok: false, setCookie: true };
  const ok = passesAgeScreen(input.month, input.year, minAge, now);
  return { ok, setCookie: !ok };
}
