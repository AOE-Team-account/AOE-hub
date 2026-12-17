// Neutral sign-up age screen (FTC COPPA guidance): the form asks for a birth
// month and year only. The age limit lives in ONE place (below) and is never
// shown to the visitor.

import { MAX_BIRTH_YEARS_BACK } from "./birth-year-range.js";

export { MAX_BIRTH_YEARS_BACK };

export const MIN_SIGNUP_AGE = 13;
export const AGE_GATE_COOKIE = "aoe_age_gate";
export const AGE_GATE_COOKIE_MAX_AGE_S = 60 * 60 * 24 * 365; // 1 year

/**
 * Countries whose own law sets a HIGHER age than 13 for a child to sign up to an
 * online service without a parent (the "digital age of consent"). Everyone else
 * gets 13. Sources: GDPR Article 8 and each EU/EEA country's own law (2026), China
 * (PIPL, under 14), South Korea (PIPA, under 14). Keys are ISO country codes, the
 * same codes the country file gives. Many of these countries are also on the
 * blocked-sign-up list today; the table still applies if that list changes.
 * (Quebec's 14 cannot be used yet: the country file has no provinces.)
 */
export const COUNTRY_MIN_SIGNUP_AGE: Readonly<Record<string, number>> = {
  AT: 14, BG: 14, CN: 14, CY: 14, CZ: 15, DE: 16, ES: 14, FR: 15, GR: 15, HR: 16,
  HU: 16, IE: 16, IT: 14, KR: 14, LI: 16, LT: 14, LU: 16, NL: 16, PL: 16, RO: 16,
  SI: 15, SK: 16,
};

/**
 * The age limit for a sign-up: 13, or the country's own higher age (table above).
 * `country` is the ISO code from the visitor's address; unknown or missing means 13.
 */
export function minSignupAge(country?: string | null): number {
  const code = typeof country === "string" ? country.trim().toUpperCase() : "";
  return Math.max(MIN_SIGNUP_AGE, COUNTRY_MIN_SIGNUP_AGE[code] ?? 0);
}

/**
 * The age used for a check: at least 13, or the hub setting if it is higher.
 * Returns null when the setting is missing or not a whole number, so the caller
 * can fail closed (the same way the blocked-countries lookup does).
 */
export function effectiveMinSignupAge(raw: unknown, country?: string | null): number | null {
  if (typeof raw !== "number" || !Number.isInteger(raw)) return null;
  return Math.max(minSignupAge(country), raw);
}

export type Birth = { month: number; year: number };

/** Whole numbers only, matching the database: month 1-2 digits, year 4 digits. Rejects "0001" and "6.0". */
function parseExactInt(value: unknown, minDigits: number, maxDigits: number): number | null {
  if (typeof value === "number") return Number.isInteger(value) ? value : null;
  if (typeof value === "string" && new RegExp(`^[0-9]{${minDigits},${maxDigits}}$`).test(value)) return Number(value);
  return null;
}

/** A valid birth month (1-12) and year (up to 120 years back, not in the future), or null. */
export function parseBirth(month: unknown, year: unknown, now: Date = new Date()): Birth | null {
  const m = parseExactInt(month, 1, 2);
  const y = parseExactInt(year, 4, 4);
  if (m === null || y === null || m < 1 || m > 12) return null;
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

export type AgeCheckInput = {
  cookieHeader?: string | null;
  secFetchSite?: string | null;
  origin?: string | null;
  referer?: string | null;
  host?: string | null;
  month?: unknown;
  year?: unknown;
};

/**
 * A different site must not be able to set the lockout cookie. `Sec-Fetch-Site:
 * cross-site` is always refused. When that header is missing, Origin (or
 * Referer if there is no Origin) is compared with the request host; a different
 * or opaque origin is treated the same way. No Origin and no Referer keeps the
 * previous behaviour (not treated as cross-site).
 */
/** Lowercase, and drop a default port (:443 or :80) so Host aoe.ai:443 matches https://aoe.ai. */
function normaliseHostHeader(host: string): string {
  return host.trim().toLowerCase().replace(/:(?:80|443)$/, "");
}

function normaliseOriginHost(url: URL): string {
  const host = url.host.toLowerCase();
  const drop = url.protocol === "https:" ? "443" : url.protocol === "http:" ? "80" : "";
  return drop && host.endsWith(`:${drop}`) ? host.slice(0, -(drop.length + 1)) : host;
}

export function isCrossSiteRequest(input: {
  secFetchSite?: string | null;
  origin?: string | null;
  referer?: string | null;
  host?: string | null;
}): boolean {
  if (input.secFetchSite === "cross-site") return true;
  if (input.secFetchSite) return false;
  const remote = (input.origin && input.origin.trim()) || (input.referer && input.referer.trim()) || "";
  if (!remote) return false;
  const expected = normaliseHostHeader(input.host ?? "");
  if (!expected || remote === "null") return true;
  try {
    return normaliseOriginHost(new URL(remote)) !== expected;
  } catch {
    return true;
  }
}

/**
 * What the sign-up page's age check answers. `ok` lets the page go on; `setCookie`
 * says the refusal must also leave the one-year cookie. A cross-site request is
 * refused without a cookie (another site must not lock a visitor out).
 */
export function ageCheckDecision(
  input: AgeCheckInput,
  minAge: number = minSignupAge(),
  now: Date = new Date(),
): { ok: boolean; setCookie: boolean } {
  if (isCrossSiteRequest(input)) return { ok: false, setCookie: false };
  if (input.cookieHeader?.split(/;\s*/).some((c) => c === `${AGE_GATE_COOKIE}=1`)) return { ok: false, setCookie: true };
  const ok = passesAgeScreen(input.month, input.year, minAge, now);
  return { ok, setCookie: !ok };
}

export type AgeCheckOutcome = { status: 200 } | { status: 403; setCookie: boolean } | { status: 500 };

/**
 * The age-check route and the Before-User-Created hook share this: read the hub
 * setting the same way, and fail closed with 500 when it is missing, not a
 * number, or the lookup itself failed.
 */
export function ageCheckOutcome(
  input: AgeCheckInput,
  setting: { data: unknown; error?: unknown },
  now: Date = new Date(),
  country?: string | null,
): AgeCheckOutcome {
  if (setting.error) return { status: 500 };
  const min = effectiveMinSignupAge(setting.data, country);
  if (min === null) return { status: 500 };
  const { ok, setCookie } = ageCheckDecision(input, min, now);
  return ok ? { status: 200 } : { status: 403, setCookie };
}
