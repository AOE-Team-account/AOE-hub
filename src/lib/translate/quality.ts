// Pure checks that decide whether a machine translation (or a remembered
// "already in this language" answer) can be trusted. No server imports, so
// unit tests can call these directly.
//
// Why (Dec 20, 2026): the AI sometimes handed English text back unchanged and
// said nothing about the language. That echo was saved forever as "same", so
// comments stayed English for readers of Chinese. These checks catch that.

const HAN = /\p{Script=Han}/u;
const LATIN = /\p{Script=Latin}/u;
const LETTER = /\p{L}/u;
const HEBREW = /\p{Script=Hebrew}/u;
const ARABIC = /\p{Script=Arabic}/u;

/** Upper bound on translated content length (rejects runaway additions/explanations). */
export function maxTranslatedContentLength(sourceText: string): number {
  return Math.max(Math.round(sourceText.length * 2.5) + 120, 200);
}

/**
 * Cheap RTL cross-script guard: a Hebrew translation must not introduce stray
 * Arabic-script letters that were not in the source (and vice versa for Arabic).
 */
export function hasRtlScriptMix(sourceText: string, output: string, targetLang: string): boolean {
  const base = normalizeLang(targetLang).split("-")[0];
  if (base === "he") return ARABIC.test(output) && !ARABIC.test(sourceText);
  if (base === "ar") return HEBREW.test(output) && !HEBREW.test(sourceText);
  return false;
}

/** True if "Alpha Omega" (with a space) was squashed into "AlphaOmega" in the translation. */
export function hasBrandSpacingSlip(sourceText: string, output: string): boolean {
  return /\bAlpha Omega\b/.test(sourceText) && /\bAlphaOmega\b/i.test(output);
}

/**
 * Guards against board-name UI keys (like "AOE experience board") staying untranslated
 * in English or duplicating the English phrase alongside a translation.
 */
export function isBadBoardNameTranslation(key: string, sourceText: string, output: string, targetLang: string): boolean {
  if (key !== "tabs.experience") return false;
  const base = normalizeLang(targetLang).split("-")[0];
  if (!base || base === "en") return false;
  return /\bexperience\s+board\b/i.test(sourceText) && /\bexperience\s+board\b/i.test(output);
}

export interface ScriptCounts {
  han: number;
  latin: number;
  letters: number;
}

export function scriptCounts(text: string): ScriptCounts {
  let han = 0;
  let latin = 0;
  let letters = 0;
  for (const ch of text) {
    if (!LETTER.test(ch)) continue;
    letters++;
    if (HAN.test(ch)) han++;
    else if (LATIN.test(ch)) latin++;
  }
  return { han, latin, letters };
}

/** Normal form of a language code: lowercase, "_" -> "-", script aliases folded. */
export function normalizeLang(code: string | null | undefined): string {
  if (!code) return "";
  const c = code.trim().toLowerCase().replace(/_/g, "-");
  if (c === "zh-hans" || c === "zh-sg" || c === "cmn-hans") return "zh-cn";
  if (c === "zh-hant" || c === "zh-hk" || c === "zh-mo" || c === "cmn-hant") return "zh-tw";
  return c;
}

/**
 * True when two language codes name the same written language.
 * "en" matches "en-US"; "zh-CN" and "zh-TW" stay different; a bare "zh" only matches a bare "zh".
 */
export function languagesMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = normalizeLang(a);
  const y = normalizeLang(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [xp, ...xr] = x.split("-");
  const [yp, ...yr] = y.split("-");
  if (xp !== yp) return false;
  if (xp === "zh") return false; // zh-CN vs zh-TW (or bare zh) are different written languages
  // Same base language: treat a bare code and a regional one as the same ("en" / "en-US", "pt" / "pt-BR").
  return xr.length === 0 || yr.length === 0;
}

export function isChineseTarget(lang: string): boolean {
  return normalizeLang(lang).split("-")[0] === "zh";
}

const NON_LATIN_LANGS = new Set([
  "zh", "ja", "ko", "ru", "uk", "be", "bg", "sr", "mk", "kk", "ky", "mn", "tg", "ar", "fa", "ur", "ps", "he", "yi",
  "hi", "mr", "ne", "bn", "pa", "gu", "ta", "te", "kn", "ml", "si", "th", "lo", "km", "my", "el", "ka", "hy", "am",
  "dv", "bo", "ug",
]);

/** True for languages normally written in the Latin alphabet (en, fr, es, de, pt, ...). */
export function isLatinScriptLanguage(lang: string): boolean {
  const base = normalizeLang(lang).split("-")[0];
  return Boolean(base) && !NON_LATIN_LANGS.has(base);
}

/** Latin-script source: has Latin letters and at most a few Chinese characters. */
export function isLatinSource(text: string): boolean {
  const c = scriptCounts(text);
  return c.latin > 0 && c.han / Math.max(1, c.letters) < 0.1;
}

/** Chinese-script source: a good share of the letters are Chinese characters. */
export function isCjkSource(text: string): boolean {
  const c = scriptCounts(text);
  return c.han > 0 && c.han / Math.max(1, c.letters) >= 0.3;
}

/**
 * Script sanity check of an AI translation.
 * - Target Chinese, Latin source: the output must contain Chinese characters.
 * - Target Latin-script language, Chinese source: the output must not be mostly Chinese.
 * Returns true when the output looks fine (or the check does not apply).
 */
export function scriptLooksTranslated(sourceText: string, output: string, targetLang: string): boolean {
  if (hasRtlScriptMix(sourceText, output, targetLang)) return false;
  const out = scriptCounts(output);
  if (isChineseTarget(targetLang) && isLatinSource(sourceText)) {
    return out.han > 0;
  }
  if (isLatinScriptLanguage(targetLang) && isCjkSource(sourceText)) {
    if (out.letters === 0) return true; // nothing to judge (numbers/symbols only)
    return out.han / out.letters < 0.5;
  }
  return true;
}

/**
 * Does the shown text's script clearly contradict the reader's language?
 * Used to spot a wrong "same" answer (Latin text shown to a Chinese reader, Chinese text shown to a Latin-script reader).
 */
export function scriptContradictsLanguage(text: string, lang: string): boolean {
  const c = scriptCounts(text);
  if (c.letters === 0) return false;
  if (isChineseTarget(lang)) return c.latin > 0 && c.han / c.letters < 0.1;
  if (isLatinScriptLanguage(lang)) return c.han / c.letters >= 0.5;
  return false;
}

/**
 * Should a remembered "same" (already in the reader's language) answer be trusted?
 * Not trusted when its source language is known and differs from the target, or when the
 * source language is unknown and the text's script contradicts the target language.
 */
export function cachedSameIsTrustworthy(sourceLang: string | null | undefined, targetLang: string, originalText: string): boolean {
  if (sourceLang && sourceLang.trim()) return languagesMatch(sourceLang, targetLang);
  return !scriptContradictsLanguage(originalText, targetLang);
}

export type AiVerdict =
  | { kind: "same" }
  | { kind: "translated" }
  | { kind: "fail"; reason: "echo" | "script" | "missing" | "length" };

/**
 * Judge one AI answer for one text.
 * "same" only when the AI says the original is already in the target language.
 * An unchanged echo whose source language is not (or not known to be) the target language is a failure.
 */
export function judgeAiAnswer(
  sourceText: string,
  answer: { source: string | null; text: string } | undefined,
  targetLang: string
): AiVerdict {
  if (!answer || !answer.text.trim()) return { kind: "fail", reason: "missing" };
  const echo = answer.text.trim() === sourceText.trim();
  if (languagesMatch(answer.source, targetLang)) return { kind: "same" };
  if (echo) return { kind: "fail", reason: "echo" };
  if (answer.text.length > maxTranslatedContentLength(sourceText)) return { kind: "fail", reason: "length" };
  if (hasBrandSpacingSlip(sourceText, answer.text)) return { kind: "fail", reason: "script" };
  if (!scriptLooksTranslated(sourceText, answer.text, targetLang)) return { kind: "fail", reason: "script" };
  return { kind: "translated" };
}
