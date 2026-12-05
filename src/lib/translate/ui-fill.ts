// The pure part of building and mending an AI-added language: which interface
// keys the AI covers, how a translated reply is checked, and the "fill in the
// missing keys" step. It has no database, no AI and no server-only imports of
// its own: everything outside is passed in (see FillDeps), so it can be tested
// with stand-ins and never calls a real service.

/** Keys used only inside the Creator panel stay in English and Chinese. */
const CREATOR_PREFIX = "creator.";
/** Creator-prefixed keys that other people (Watchers, Deacons) also see, so the AI covers them. */
export const AI_CREATOR_ALLOWLIST: ReadonlySet<string> = new Set(["creator.didNotWork"]);

/** A key that fails the check this many times is left in English and not tried again. */
export const MAX_FILL_TRIES = 3;
/** Interface strings translated per AI call. */
export const CHUNK = 40;

/**
 * The one spelling of a language code the hub uses. zh-cn, ZH-CN, zh-Hans, zh-SG and
 * plain zh are zh-CN; zh-tw, zh-Hant, zh-HK, zh-MO are zh-TW; en-GB etc. are en. Any
 * other code gets the standard casing (pt-br becomes pt-BR). Null when it is not a code.
 */
export function normalizeLangCode(raw: string): string | null {
  const tag = raw.trim().toLowerCase();
  if (!/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/.test(tag)) return null;
  if (tag === "en" || tag.startsWith("en-")) return "en";
  if (tag === "zh" || tag.startsWith("zh-")) return /(^|-)(hant|tw|hk|mo)(-|$)/.test(tag) ? "zh-TW" : "zh-CN";
  try {
    return Intl.getCanonicalLocales(tag)[0] ?? null;
  } catch {
    return null;
  }
}

export function isAiKey(key: string): boolean {
  return !key.startsWith(CREATOR_PREFIX) || AI_CREATOR_ALLOWLIST.has(key);
}

/** The keys an AI-added language covers: all interface keys except the Creator-only ones. */
export function uiKeysForAi(en: Record<string, string>): string[] {
  return Object.keys(en).filter(isAiKey);
}

const PLACEHOLDERS = /\{\w+\}/g;
const TAGS = /<\/?\w+>/g;
// Anything that opens like a tag but is not a bare <b> / </b> (attributes, <!--, <?...) is refused.
const ODD_TAG = /<(?!\/?\w+>)[A-Za-z\/!?]/;
const SCRIPT_URL = /j\s*a\s*v\s*a\s*s\s*c\s*r\s*i\s*p\s*t\s*:/i;
/** A translation may be longer than its English, but not without limit. */
export const maxTranslatedLength = (source: string) => Math.max(source.length * 4, 2000);
const sameSet = (a: string | null, b: string | null, re: RegExp) => {
  const x = (a?.match(re) ?? []).sort().join("|");
  const y = (b?.match(re) ?? []).sort().join("|");
  return x === y;
};

/**
 * Checks the AI's answer for the asked keys. A translation is kept only when it
 * is a non-empty string with exactly the English text's {placeholders} and tags.
 * Everything else is "bad" and stays English.
 */
export function validateTranslations(
  en: Record<string, string>,
  keys: readonly string[],
  out: Record<string, unknown> | null,
): { good: { key: string; value: string }[]; bad: string[] } {
  const good: { key: string; value: string }[] = [];
  const bad: string[] = [];
  for (const key of keys) {
    const v = out?.[key];
    if (
      typeof v !== "string" || !v.trim() || v.length > maxTranslatedLength(en[key] ?? "") ||
      ODD_TAG.test(v) || (SCRIPT_URL.test(v) && !SCRIPT_URL.test(en[key] ?? "")) ||
      !sameSet(en[key], v, PLACEHOLDERS) || !sameSet(en[key], v, TAGS)
    ) {
      bad.push(key);
      continue;
    }
    good.push({ key, value: v });
  }
  return { good, bad };
}

/**
 * Keys still to translate: not stored yet and not given up on. Keys never tried
 * come first, then those that failed fewest times; at most `limit` are returned.
 */
export function pickMissing(
  keys: readonly string[],
  have: ReadonlySet<string>,
  tries: ReadonlyMap<string, number>,
  limit: number,
  maxTries: number = MAX_FILL_TRIES,
): { pick: string[]; fillable: string[]; givenUp: number } {
  const missing = keys.filter((k) => !have.has(k));
  const fillable = missing.filter((k) => (tries.get(k) ?? 0) < maxTries);
  const ordered = [...fillable].sort((a, b) => (tries.get(a) ?? 0) - (tries.get(b) ?? 0));
  return { pick: ordered.slice(0, limit), fillable, givenUp: missing.length - fillable.length };
}

export interface FillDeps {
  /** The language's row, or null when unknown. */
  language(code: string): Promise<{ englishName: string; status: string } | null>;
  /** Keys that already have a stored translation. */
  haveKeys(code: string): Promise<Set<string>>;
  /** How many times each key failed the check so far. */
  triesFor(code: string): Promise<Map<string, number>>;
  /** One AI call for the given keys. Throws when the AI service fails or is busy; null for an unusable answer. */
  translate(code: string, englishName: string, input: Record<string, string>): Promise<Record<string, unknown> | null>;
  /** Stores checked translations. False when it could not. */
  save(code: string, good: { key: string; value: string }[]): Promise<boolean>;
  /** Adds one to the failure count of each key. */
  recordFailures(code: string, keys: string[]): Promise<void>;
  /** True while the language is resting after too many unusable AI answers. */
  resting(code: string): Promise<boolean>;
  /** Notes whether the AI's answer was usable (3 unusable in a row start a rest). */
  noteOutcome(code: string, usable: boolean): Promise<void>;
  /** Takes one chunk from today's interface allowance; false when it is used up. */
  takeBudget(): Promise<boolean>;
  /** Gives the chunk back (the AI service gave no answer at all, or the save failed). */
  refundBudget(): Promise<void>;
}

export type FillResult =
  | { ok: true; filled: number; remaining: number; paused?: boolean }
  | { ok: false; error: string };

/**
 * Translates the next block of MISSING keys of a language that is already
 * ready. `remaining` counts keys never tried yet, so a caller that loops on it
 * stops once only retries are left (those wait for a later visit). Keys that
 * fail the check are counted and given up on after MAX_FILL_TRIES.
 */
export async function fillMissingStep(deps: FillDeps, code: string, en: Record<string, string>): Promise<FillResult> {
  const row = await deps.language(code);
  if (!row) return { ok: false, error: "Unknown language." };
  // A language still being built is finished by the build, not here.
  if (row.status !== "ready") return { ok: true, filled: 0, remaining: 0 };

  // Resting after repeated unusable answers: no AI call, and the caller stops looping.
  if (await deps.resting(code)) return { ok: true, filled: 0, remaining: 0, paused: true };

  const keys = uiKeysForAi(en);
  const [have, tries] = await Promise.all([deps.haveKeys(code), deps.triesFor(code)]);
  const { pick, fillable } = pickMissing(keys, have, tries, CHUNK);
  const untried = (list: readonly string[]) => list.filter((k) => (tries.get(k) ?? 0) === 0).length;
  if (pick.length === 0) return { ok: true, filled: 0, remaining: 0 };

  if (!(await deps.takeBudget())) return { ok: true, filled: 0, remaining: untried(fillable), paused: true };

  const input: Record<string, string> = {};
  for (const k of pick) input[k] = en[k];
  let out: Record<string, unknown> | null;
  try {
    out = await deps.translate(code, row.englishName, input);
  } catch {
    await deps.refundBudget();
    return { ok: false, error: "The translation service is busy right now. It will carry on later." };
  }
  if (!out) {
    // The AI answered but not with usable JSON: the call was paid for, so it keeps
    // counting against the allowance and the keys, and repeated ones rest the language.
    await deps.recordFailures(code, pick);
    await deps.noteOutcome(code, false);
    return { ok: false, error: "The translation service gave an unusable answer. It will try again." };
  }

  const { good, bad } = validateTranslations(en, pick, out);
  if (good.length && !(await deps.save(code, good))) {
    await deps.refundBudget();
    return { ok: false, error: "Could not save the translation. It will try again." };
  }
  if (bad.length) await deps.recordFailures(code, bad);
  await deps.noteOutcome(code, good.length > 0);
  const done = new Set(pick);
  return { ok: true, filled: good.length, remaining: untried(fillable.filter((k) => !done.has(k))) };
}
