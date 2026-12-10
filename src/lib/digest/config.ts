// The weekly best-posts email: the settings that are meant to be changed in ONE place.
//
// DIGEST_OPT_IN_DEFAULT: the starting state of the "send me the weekly email" box on the sign-up form
// and on the policy-update (re-consent) page. false = the box starts EMPTY and a member must tick it
// (opt-in, the safe choice while the Privacy Policy and the law check are not done). To switch to
// "on, with an off switch", change this ONE value to true: both forms then start ticked, and what the
// form shows is what is saved. Nothing else needs to change (the database column default stays false
// on purpose: a member who never saw the box is never signed up). Check with Leo first (Canada's CASL
// and similar laws normally want an opt-in) before flipping it.
export const DIGEST_OPT_IN_DEFAULT = false;

// Shown in every email (the sender block and footer).
export const DIGEST_SENDER_NAME = "AOEhub";
export const DIGEST_OFFICIAL_SITE = "https://aoe.ai";

/** Weekly job size: the most members one run emails (the rest wait for the next run). */
export const DIGEST_MAX_PER_RUN = 2000;
/** A member is emailed at most once in this many days. */
export const DIGEST_MIN_DAYS_BETWEEN = 6;
export const DIGEST_PINNED_MAX = 3;
export const DIGEST_NEWS_MAX = 2;
/** News older than this many days is not used. */
export const DIGEST_NEWS_MAX_AGE_DAYS = 14;

// The countries a member can pick for the news. The pick is stored as a two-letter code
// (profiles.digest_country). Buzzora posts store the country as free English text ("Canada",
// "Texas", "United Kingdom"), so each country lists the words that count as a match. Matching is
// done on the server only. To add a country, add a line here.
export interface DigestCountry { code: string; name: string; aliases: string[] }

const US_STATES = ["alabama", "alaska", "arizona", "arkansas", "california", "colorado", "connecticut", "delaware", "florida", "georgia", "hawaii", "idaho", "illinois", "indiana", "iowa", "kansas", "kentucky", "louisiana", "maine", "maryland", "massachusetts", "michigan", "minnesota", "mississippi", "missouri", "montana", "nebraska", "nevada", "new hampshire", "new jersey", "new mexico", "new york", "north carolina", "north dakota", "ohio", "oklahoma", "oregon", "pennsylvania", "rhode island", "south carolina", "south dakota", "tennessee", "texas", "utah", "vermont", "virginia", "washington", "west virginia", "wisconsin", "wyoming", "district of columbia"];
const CA_PROVINCES = ["alberta", "british columbia", "manitoba", "new brunswick", "newfoundland and labrador", "nova scotia", "ontario", "prince edward island", "quebec", "québec", "saskatchewan", "yukon", "northwest territories", "nunavut"];

export const DIGEST_COUNTRIES: readonly DigestCountry[] = [
  { code: "US", name: "United States", aliases: ["united states", "united states of america", "usa", "us", "u.s.", "u.s.a.", "america", ...US_STATES] },
  { code: "CA", name: "Canada", aliases: ["canada", ...CA_PROVINCES] },
  { code: "GB", name: "United Kingdom", aliases: ["united kingdom", "uk", "u.k.", "great britain", "britain", "england", "scotland", "wales", "northern ireland"] },
  { code: "AU", name: "Australia", aliases: ["australia"] },
  { code: "NZ", name: "New Zealand", aliases: ["new zealand"] },
  { code: "IE", name: "Ireland", aliases: ["ireland"] },
  { code: "TW", name: "Taiwan", aliases: ["taiwan"] },
  { code: "HK", name: "Hong Kong", aliases: ["hong kong"] },
  { code: "JP", name: "Japan", aliases: ["japan"] },
  { code: "DE", name: "Germany", aliases: ["germany"] },
  { code: "FR", name: "France", aliases: ["france"] },
  { code: "NL", name: "Netherlands", aliases: ["netherlands", "the netherlands", "holland"] },
  { code: "DK", name: "Denmark", aliases: ["denmark"] },
  { code: "FI", name: "Finland", aliases: ["finland"] },
  { code: "ES", name: "Spain", aliases: ["spain"] },
];

export function isDigestCountryCode(value: unknown): value is string {
  return typeof value === "string" && DIGEST_COUNTRIES.some((c) => c.code === value);
}

/** A saved country code, or null when it is missing or not on the list. */
export function cleanDigestCountry(value: unknown): string | null {
  return isDigestCountryCode(value) ? value : null;
}

/** Does a Buzzora post's free-text country (for example "Texas" or "Canada (Ontario)") belong to this country code? */
export function postMatchesCountry(postCountry: string | null | undefined, code: string | null | undefined): boolean {
  const country = DIGEST_COUNTRIES.find((c) => c.code === code);
  if (!country || !postCountry) return false;
  const pieces = postCountry.toLowerCase().split(/[,/()&;]|\s-\s|\s–\s/).map((p) => p.trim()).filter(Boolean);
  return pieces.some((p) => country.aliases.includes(p));
}

/** The last check before an email: opted in AND no parent or guardian switched it off. (The database list already filters this; this is the second lock.) */
export function canReceiveDigest(m: { opt_in: boolean; parent_off: boolean }): boolean {
  return m.opt_in === true && m.parent_off !== true;
}
