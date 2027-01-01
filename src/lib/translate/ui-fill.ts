const HEBREW_SCRIPT = /\p{Script=Hebrew}/u;
const ARABIC_SCRIPT = /\p{Script=Arabic}/u;

function hasRtlScriptMix(sourceText: string, output: string, targetLang: string): boolean {
  const base = targetLang.trim().toLowerCase().replace(/_/g, "-").split("-")[0];
  if (base === "he") return ARABIC_SCRIPT.test(output) && !ARABIC_SCRIPT.test(sourceText);
  if (base === "ar") return HEBREW_SCRIPT.test(output) && !HEBREW_SCRIPT.test(sourceText);
  return false;
}

function hasBrandSpacingSlip(sourceText: string, output: string): boolean {
  return /\bAlpha Omega\b/.test(sourceText) && /\bAlphaOmega\b/i.test(output);
}

function isBadBoardNameTranslation(key: string, sourceText: string, output: string, targetLang: string): boolean {
  if (key !== "tabs.experience") return false;
  const base = targetLang.trim().toLowerCase().replace(/_/g, "-").split("-")[0];
  if (!base || base === "en") return false;
  return /\bexperience\s+board\b/i.test(sourceText) && /\bexperience\s+board\b/i.test(output);
}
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
 * The one spelling of a language code the hub uses. zh-cn, ZH-CN, zh-Hans, zh-SG,
 * plain zh, and the three-letter codes zho, cmn and chi are zh-CN; zh-tw, zh-Hant,
 * zh-HK, zh-MO and cmn-Hant are zh-TW; en-GB, eng and so on are en. Any other
 * code gets the standard casing (pt-br becomes pt-BR). Null when it is not a code.
 *
 * Canonicalise first (including 3-letter to 2-letter), then apply the zh/en
 * rules, and repeat until the code stops changing.
 */
export function normalizeLangCode(raw: string): string | null {
  let tag = raw.trim().toLowerCase();
  if (!/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/.test(tag)) return null;
  for (let i = 0; i < 8; i++) {
    const next = canonicalStep(tag);
    if (!next) return null;
    if (next === tag) return tag;
    tag = next;
  }
  return tag;
}

function canonicalStep(tag: string): string | null {
  let next = tag;
  try {
    const [canonical] = Intl.getCanonicalLocales(tag);
    if (canonical) next = canonical;
  } catch {
    // Keep the tag and still apply the zh/en rules below.
  }
  const lower = next.toLowerCase();
  if (lower === "en" || lower.startsWith("en-")) return "en";
  if (lower === "zh" || lower.startsWith("zh-")) return /(^|-)(hant|tw|hk|mo)(-|$)/.test(lower) ? "zh-TW" : "zh-CN";
  return next;
}

const EMAIL = /\b[\w.+-]+@[\w.-]+\.\w+/;
const HANDLE = /(^|[^\w.])@[\w][\w.-]*\w/;
const URL_HOST = /\bhttps?:\/\/[a-z0-9]/i;

/**
 * A key that carries an address, handle or URL must stay in English: the AI
 * is not asked to translate it. Account keys (*.account, contact.email) are
 * always included, and so is any key whose English value contains an email,
 * @handle or http(s) address.
 */
export function isPinnedFactKey(key: string, english: string = ""): boolean {
  if (key === "contact.email" || /\.account$/.test(key)) return true;
  return EMAIL.test(english) || HANDLE.test(english) || URL_HOST.test(english);
}

export function isAiKey(key: string, english: string = ""): boolean {
  if (key.startsWith(CREATOR_PREFIX) && !AI_CREATOR_ALLOWLIST.has(key)) return false;
  if (isPinnedFactKey(key, english)) return false;
  return true;
}

/** The keys an AI-added language covers: all interface keys except the Creator-only ones and pinned fact keys. */
export function uiKeysForAi(en: Record<string, string>): string[] {
  return Object.keys(en).filter((k) => isAiKey(k, en[k]));
}

const PLACEHOLDERS = /\{\w+\}/g;
const TAGS = /<\/?\w+>/g;
// Anything that opens like a tag but is not a bare <b> / </b> (attributes, <!--, <?...) is refused.
const ODD_TAG = /<(?!\/?\w+>)[A-Za-z\/!?]/;
/** Named or numeric HTML entities. */
const ENTITY = /&(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);/;
/** Zero-width, soft-hyphen, and bidirectional format characters. */
const INVISIBLE = /[\u00AD\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/u;
/** A translation may be longer than its English, but not without limit. */
export const maxTranslatedLength = (source: string) => Math.max(source.length * 4, 2000);
const sameSet = (a: string | null, b: string | null, re: RegExp) => {
  const x = (a?.match(re) ?? []).sort().join("|");
  const y = (b?.match(re) ?? []).sort().join("|");
  return x === y;
};

const ALLOWED_SCHEMES = new Set(["https:", "mailto:"]);
const NAMED_SCHEME = /(?:javascript|vbscript|data|file|blob|about|view-source|tel|sms|intent|shell|smb):/g;
const SLASH_SCHEME = /[a-z][a-z0-9+.-]*:\/\//g;
const SAFE_SCHEME = /\b(?:https?|mailto|ftp|ws|wss):/g;

/** NFKC, decode percent-encoded letters, drop format characters. Regular spaces stay, so "Visit https://…" is not read as one word. */
function forSchemeCheck(s: string): string {
  const nfkc = s.normalize("NFKC");
  const decoded = nfkc.replace(/%([0-9a-fA-F]{2})/g, (_, h) => {
    const n = parseInt(h, 16);
    if ((n >= 65 && n <= 90) || (n >= 97 && n <= 122) || n === 58 || n === 47) return String.fromCharCode(n);
    return `%${h}`;
  });
  return decoded.replace(/[\u00AD\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/gu, "").toLowerCase();
}

function namesOf(re: RegExp, text: string): string[] {
  return [...text.matchAll(re)].map((m) => {
    const t = m[0].toLowerCase();
    const colon = t.indexOf(":");
    return colon >= 0 ? t.slice(0, colon + 1) : t;
  });
}

function schemesIn(s: string): string[] {
  const text = forSchemeCheck(s);
  // Packed copy is only for disguised names such as "java script:".
  return [...new Set([...namesOf(SAFE_SCHEME, text), ...namesOf(SLASH_SCHEME, text), ...namesOf(NAMED_SCHEME, text.replace(/\s+/g, ""))])];
}

function hasDisallowedScheme(value: string, source: string): boolean {
  const allowedFromSource = new Set(schemesIn(source));
  for (const scheme of schemesIn(value)) {
    if (!ALLOWED_SCHEMES.has(scheme) && !allowedFromSource.has(scheme)) return true;
  }
  return false;
}

/**
 * Checks the AI's answer for the asked keys. A translation is kept only when it
 * is a non-empty string with exactly the English text's {placeholders} and tags.
 * Everything else is "bad" and stays English. Pinned fact keys must keep the
 * exact English value if they are ever sent.
 */
export function validateTranslations(
  en: Record<string, string>,
  keys: readonly string[],
  out: Record<string, unknown> | null,
  targetLang?: string,
): { good: { key: string; value: string }[]; bad: string[] } {
  const good: { key: string; value: string }[] = [];
  const bad: string[] = [];
  for (const key of keys) {
    const source = en[key] ?? "";
    const v = out?.[key];
    if (isPinnedFactKey(key, source)) {
      if (typeof v !== "string" || v !== source) bad.push(key);
      else good.push({ key, value: v });
      continue;
    }
    if (
      typeof v !== "string" || !v.trim() || v.length > maxTranslatedLength(source) ||
      ODD_TAG.test(v) || (ENTITY.test(v) && !ENTITY.test(source)) ||
      (INVISIBLE.test(v) && !INVISIBLE.test(source)) || hasDisallowedScheme(v, source) ||
      !sameSet(source, v, PLACEHOLDERS) || !sameSet(source, v, TAGS) ||
      hasBrandSpacingSlip(source, v) ||
      (targetLang ? hasRtlScriptMix(source, v, targetLang) || isBadBoardNameTranslation(key, source, v, targetLang) : false)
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
const BADGE_OR_TAG_PREFIXES = [
  "badge.",
  "files.badge.",
  "files.section.",
  "files.media.",
  "exp.cat.",
  "buzz.tab.",
];
const BADGE_OR_TAG_EXACT = new Set(["exp.fromAoehub", "exp.pinned", "game.playable"]);

/** True for visible badge, category, and tag UI keys so AI-added languages fill them first. */
export function isBadgeOrTagKey(key: string): boolean {
  return BADGE_OR_TAG_EXACT.has(key) || BADGE_OR_TAG_PREFIXES.some((p) => key.startsWith(p));
}

export function pickMissing(
  keys: readonly string[],
  have: ReadonlySet<string>,
  tries: ReadonlyMap<string, number>,
  limit: number,
  maxTries: number = MAX_FILL_TRIES,
): { pick: string[]; fillable: string[]; givenUp: number } {
  const missing = keys.filter((k) => !have.has(k));
  const fillable = missing.filter((k) => (tries.get(k) ?? 0) < maxTries);
  const ordered = [...fillable].sort((a, b) => {
    const td = (tries.get(a) ?? 0) - (tries.get(b) ?? 0);
    if (td !== 0) return td;
    return Number(isBadgeOrTagKey(b)) - Number(isBadgeOrTagKey(a));
  });
  return { pick: ordered.slice(0, limit), fillable, givenUp: missing.length - fillable.length };
}

/**
 * Reads every row of a paged list. Stops only on an empty page (not on a short
 * one), so a server whose own page size is below `pageSize` is still fully read.
 * Throws if a page cannot be read.
 */
export async function readAllPages<T>(
  fetchPage: (from: number, to: number) => Promise<T[]>,
  pageSize: number = 1000,
  maxPages: number = 50,
): Promise<T[]> {
  const out: T[] = [];
  let from = 0;
  for (let i = 0; i < maxPages; i++) {
    const rows = await fetchPage(from, from + pageSize - 1);
    if (rows.length === 0) break;
    out.push(...rows);
    from += rows.length;
  }
  return out;
}

/**
 * True when the AI was not reached or the provider was down: those calls are
 * refunded. False for an unusable answer, including an HTTP 200 with empty text
 * ("empty answer"). Only 429, 5xx and network errors are treated as unreachable.
 */
export function isProviderUnreachable(err: unknown): boolean {
  const status =
    err && typeof err === "object" && "status" in err && typeof (err as { status: unknown }).status === "number"
      ? (err as { status: number }).status
      : undefined;
  const msg =
    err instanceof Error
      ? err.message
      : err && typeof err === "object" && "message" in err
        ? String((err as { message: unknown }).message)
        : "";
  if (/empty answer/i.test(msg)) return false;
  if (status === 429 || (status !== undefined && status >= 500)) return true;
  if (status !== undefined) return false;
  return true;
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
  /** True while the language is resting after too many unusable AI answers. Throws if the rest state cannot be read. */
  resting(code: string): Promise<boolean>;
  /** Notes whether the AI's answer was usable (3 unusable in a row start a rest). */
  noteOutcome(code: string, usable: boolean): Promise<void>;
  /** Takes one chunk from today's interface allowance; false when it is used up. */
  takeBudget(): Promise<boolean>;
  /** Gives the chunk back (the AI service was down or unreachable, or the save failed). */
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

  // Resting after repeated unusable answers, or the rest table could not be
  // read: no AI call, and the caller stops looping (fail closed).
  try {
    if (await deps.resting(code)) return { ok: true, filled: 0, remaining: 0, paused: true };
  } catch {
    return { ok: true, filled: 0, remaining: 0, paused: true };
  }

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
  } catch (err) {
    if (!isProviderUnreachable(err)) {
      // The provider answered (including an empty body) but not usefully: paid for, so charged.
      await deps.recordFailures(code, pick);
      await deps.noteOutcome(code, false);
      return { ok: false, error: "The translation service gave an unusable answer. It will try again." };
    }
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

  const { good, bad } = validateTranslations(en, pick, out, code);
  if (good.length && !(await deps.save(code, good))) {
    await deps.refundBudget();
    return { ok: false, error: "Could not save the translation. It will try again." };
  }
  if (bad.length) await deps.recordFailures(code, bad);
  await deps.noteOutcome(code, good.length > 0);
  const done = new Set(pick);
  return { ok: true, filled: good.length, remaining: untried(fillable.filter((k) => !done.has(k))) };
}
