// The sign-up email block list: one way to write an email everywhere (trim + lowercase),
// the same rule the database CHECK uses (email = lower(btrim(email))).
// The word the database trigger raises when a blocked email tries to sign up.
export const EMAIL_BLOCKED_CODE = "email_blocked";
export const BLOCK_NOTE_MAX = 1000;

export function normalizeEmail(raw: unknown): string {
  return typeof raw === "string" ? raw.trim().toLowerCase() : "";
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

// A note is optional: trimmed, empty becomes null, cut at BLOCK_NOTE_MAX characters.
export function cleanNote(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const n = raw.trim().slice(0, BLOCK_NOTE_MAX);
  return n === "" ? null : n;
}
