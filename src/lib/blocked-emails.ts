// The sign-up email block list.
//
// Two forms of an address:
//  * the DISPLAY form (blocked_emails.email): what the Creator typed, with only the spaces at
//    both ends removed (cleanEmail). Shown in the panel as entered.
//  * the MATCH key (blocked_emails.normalized_email): normalizeEmailForBlock below. The database
//    function public.normalize_email_for_block (migration 29) does the same steps and is the one
//    that decides: the sign-up trigger, the hook and the Creator list all call the database, so
//    lowercasing happens in ONE place (Postgres). This JS twin exists for tests, validation and
//    hints. Keep both in step: the constants below are copied into the migration, and a test
//    checks that the SQL text contains them.
//
// Steps of the match key: Unicode NFKC (full-width letters become plain letters), trim Unicode
// spaces, lowercase, fold look-alike Cyrillic/Greek letters to Latin, then split at the last @:
// domain loses a trailing dot and googlemail.com becomes gmail.com; the local part loses
// everything from the first + (a "+tag", only if something is left before it); for gmail.com the
// dots of the local part are removed too.

/** The word the database trigger raises when a blocked email tries to sign up or change to it. */
export const EMAIL_BLOCKED_CODE = "email_blocked";
export const BLOCK_NOTE_MAX = 1000;

/** Spaces trimmed from both ends: ASCII whitespace, NBSP, the Unicode space separators (incl. zero-width space), line/paragraph separators, ideographic space, BOM. Same text in SQL. */
export const EMAIL_SPACE_CLASS = String.raw`[\t\n\v\f\r \u00a0\u1680\u2000-\u200b\u2028\u2029\u202f\u205f\u3000\ufeff]`;
/** Look-alike letters (after lowercasing) and the Latin letters they are folded to. Same text in SQL (translate). */
export const EMAIL_FOLD_FROM = "асеорхуіјѕһԁԛԝοναιρυκ";
export const EMAIL_FOLD_TO = "aceopxyijshdqwovaipuk";

const TRIM_RE = new RegExp(`^${EMAIL_SPACE_CLASS}+|${EMAIL_SPACE_CLASS}+$`, "g");
const FOLD = new Map<string, string>([...EMAIL_FOLD_FROM].map((c, i) => [c, [...EMAIL_FOLD_TO][i]]));

/** The display form: the typed address with Unicode spaces removed at both ends (case kept). */
export function cleanEmail(raw: unknown): string {
  return typeof raw === "string" ? raw.replace(TRIM_RE, "") : "";
}

/** JS twin of public.normalize_email_for_block (see the top of this file). */
export function normalizeEmailForBlock(raw: unknown): string {
  if (typeof raw !== "string") return "";
  let s = raw.normalize("NFKC").replace(TRIM_RE, "").toLowerCase();
  s = [...s].map((c) => FOLD.get(c) ?? c).join("");
  const at = s.lastIndexOf("@");
  if (at < 0) return s;
  let local = s.slice(0, at);
  let domain = s.slice(at + 1).replace(/\.+$/, "");
  if (domain === "googlemail.com") domain = "gmail.com";
  const plus = local.indexOf("+");
  if (plus > 0) local = local.slice(0, plus);
  if (domain === "gmail.com" && local.replace(/\./g, "") !== "") local = local.replace(/\./g, "");
  return `${local}@${domain}`;
}

// A simple, strict-enough shape check (one @, no spaces, a dot in the domain, at most 254 characters).
// Supabase checks the address properly when it sends mail; this only stops obvious junk.
export function isPlausibleEmail(email: string): boolean {
  return email.length <= 254 && /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(email);
}

// True when a sign-up error from Supabase means "this email is on the block list".
export function isEmailBlockedMessage(message: string | undefined | null): boolean {
  return typeof message === "string" && message.includes(EMAIL_BLOCKED_CODE);
}

// A note is optional: trimmed, empty becomes null. Longer than BLOCK_NOTE_MAX is refused by the caller (noteTooLong).
export function cleanNote(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const n = raw.trim();
  return n === "" ? null : n;
}

export function noteTooLong(raw: unknown): boolean {
  return typeof raw === "string" && raw.trim().length > BLOCK_NOTE_MAX;
}
