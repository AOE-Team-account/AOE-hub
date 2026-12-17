// The "Custom" kind of Experience post (Dec 17, 2026). Plain text only, at most
// 30 characters, trimmed. The database checks the same rules (migration 54).
export const CUSTOM_KIND_MAX = 30;

/** Trim, turn runs of spaces and line breaks into one space, and drop < and > and control characters. */
export function cleanCustomKind(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/[<>\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** True when the cleaned custom kind can be saved. */
export function validCustomKind(raw: unknown): boolean {
  const k = cleanCustomKind(raw);
  return k.length >= 1 && [...k].length <= CUSTOM_KIND_MAX;
}
