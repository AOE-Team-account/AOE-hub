// Remembers that the person chose a language in this browser and it may not be
// saved on their profile yet (for example the save was still on its way when
// they signed out). After the next sign-in, that choice is kept and saved,
// instead of an older language saved on the profile.
export const LANG_PENDING_KEY = "aoehub.langPending";

export function markLanguageChosen(): void {
  try {
    window.localStorage.setItem(LANG_PENDING_KEY, "1");
  } catch {
    /* storage blocked: the profile language is used as before */
  }
}

export function languageChoicePending(): boolean {
  try {
    return window.localStorage.getItem(LANG_PENDING_KEY) === "1";
  } catch {
    return false;
  }
}

export function clearLanguageChoicePending(): void {
  try {
    window.localStorage.removeItem(LANG_PENDING_KEY);
  } catch {
    /* ignore */
  }
}

/**
 * What to do once, right after sign-in.
 * - "keep": this browser has a language the person chose that is not saved yet; keep it and save it.
 * - "adopt": use the language saved on the profile.
 * - "save": the profile has no language yet; save the one shown now.
 */
export function signInLanguageDecision(input: { pending: boolean; profileLang: string | null | undefined; currentLang: string }): "keep" | "adopt" | "save" | "none" {
  if (input.pending) return input.profileLang === input.currentLang ? "none" : "keep";
  if (input.profileLang && input.profileLang !== input.currentLang) return "adopt";
  if (!input.profileLang) return "save";
  return "none";
}
