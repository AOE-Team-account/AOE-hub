// Short-lived, same-tab flag so /blocked can show the "cannot tell" wording
// without putting a reason, country or address in the URL. Only the sign-up
// page writes it, and /blocked reads and clears it. Missing or unreadable
// storage is treated as the normal (country) version.

export const BLOCKED_REASON_STORAGE_KEY = "aoe-blocked-reason";

export function storeBlockedUnknownReason(): void {
  try {
    sessionStorage.setItem(BLOCKED_REASON_STORAGE_KEY, "unknown");
  } catch {
    // Private mode or missing storage: the page will show the country version.
  }
}

/** Reads and clears the flag. True only for the exact value "unknown". */
export function takeBlockedUnknownReason(): boolean {
  try {
    const value = sessionStorage.getItem(BLOCKED_REASON_STORAGE_KEY);
    sessionStorage.removeItem(BLOCKED_REASON_STORAGE_KEY);
    return value === "unknown";
  } catch {
    return false;
  }
}
