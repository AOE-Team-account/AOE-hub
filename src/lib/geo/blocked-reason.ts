// Short-lived, same-tab flag so /blocked can show the "cannot tell" wording
// without putting a reason, country or address in the URL. Only the sign-up
// page writes it, and /blocked reads and clears it. The flag carries the time
// it was written and is ignored when older than 60 seconds, so a stale flag
// cannot show the cannot-tell wording later in the same tab. Missing or
// unreadable storage is treated as the normal (country) version.

export const BLOCKED_REASON_STORAGE_KEY = "aoe-blocked-reason";
export const BLOCKED_REASON_MAX_AGE_MS = 60_000;

export function storeBlockedUnknownReason(now: number = Date.now()): void {
  try {
    sessionStorage.setItem(BLOCKED_REASON_STORAGE_KEY, `unknown:${now}`);
  } catch {
    // Private mode or missing storage: the page will show the country version.
  }
}

/** Removes the flag (used on every new sign-up attempt, so an old one never lingers). */
export function clearBlockedUnknownReason(): void {
  try {
    sessionStorage.removeItem(BLOCKED_REASON_STORAGE_KEY);
  } catch {
    // Nothing to clear.
  }
}

/** Reads and clears the flag. True only for "unknown:<time>" written at most 60 seconds ago. */
export function takeBlockedUnknownReason(now: number = Date.now()): boolean {
  try {
    const value = sessionStorage.getItem(BLOCKED_REASON_STORAGE_KEY);
    sessionStorage.removeItem(BLOCKED_REASON_STORAGE_KEY);
    const match = value === null ? null : /^unknown:(\d{1,15})$/.exec(value);
    if (!match) return false;
    const age = now - Number(match[1]);
    return age >= 0 && age <= BLOCKED_REASON_MAX_AGE_MS;
  } catch {
    return false;
  }
}
