// Configuration, glossary, response parsing, and backoff helpers for the
// 19 pre-translated languages. Pure module (no server-only or DB imports) so
// unit tests and scripts can import it directly.

/** The 19 pre-translated languages: 3 written (en, zh-CN, zh-TW) + 16 AI-translated. */
export const PRETRANSLATED_LANGUAGES = [
  "en",
  "zh-CN",
  "zh-TW",
  "ja",
  "ko",
  "fr",
  "es",
  "nl",
  "pt",
  "de",
  "it",
  "fi",
  "nb",
  "sv",
  "da",
  "pl",
  "el",
  "ar",
  "he",
] as const;

export type PretranslatedLanguage = (typeof PRETRANSLATED_LANGUAGES)[number];

export interface PretranslatedAiLanguage {
  code: Exclude<PretranslatedLanguage, "en" | "zh-CN" | "zh-TW">;
  englishName: string;
  nativeName: string;
}

/** The 16 non-static languages pre-translated via the hub's Gemini (Groq fallback). */
export const PRETRANSLATED_AI_LANGUAGES: readonly PretranslatedAiLanguage[] = [
  { code: "ja", englishName: "Japanese", nativeName: "日本語" },
  { code: "ko", englishName: "Korean", nativeName: "한국어" },
  { code: "fr", englishName: "French", nativeName: "Français" },
  { code: "es", englishName: "Spanish", nativeName: "Español" },
  { code: "nl", englishName: "Dutch", nativeName: "Nederlands" },
  { code: "pt", englishName: "Portuguese", nativeName: "Português" },
  { code: "de", englishName: "German", nativeName: "Deutsch" },
  { code: "it", englishName: "Italian", nativeName: "Italiano" },
  { code: "fi", englishName: "Finnish", nativeName: "Suomi" },
  { code: "nb", englishName: "Norwegian Bokmål", nativeName: "Norsk bokmål" },
  { code: "sv", englishName: "Swedish", nativeName: "Svenska" },
  { code: "da", englishName: "Danish", nativeName: "Dansk" },
  { code: "pl", englishName: "Polish", nativeName: "Polski" },
  { code: "el", englishName: "Greek", nativeName: "Ελληνικά" },
  { code: "ar", englishName: "Arabic", nativeName: "العربية" },
  { code: "he", englishName: "Hebrew", nativeName: "עברית" },
];

/**
 * Shared glossary rules appended to translation prompts (content, UI strings,
 * and user-added languages).
 */
export const TRANSLATION_GLOSSARY_RULES = [
  'Glossary & fidelity rules (must follow strictly):',
  '- Translate ONLY what is written in the source text. Never add sentences, explanations, examples, or extra details that are not in the original.',
  '- For languages other than Simplified Chinese and Traditional Chinese, keep brand names unchanged with exact spacing: "AOE", "Alpha Omega", "Alpha Omega Education" (always keep the space between Alpha and Omega, never "AlphaOmega"), "AOE Hub", "AOEhub", "AOE Team", and "Buzzora".',
  '- For board names such as "AOE experience board": keep "AOE" unchanged in Latin letters and translate only the remaining words ("experience board") into the target language. Never leave the whole phrase in English and never duplicate both the English and translated names.',
  '- In Simplified Chinese (zh-CN): translate "AOE" / "Alpha Omega Education" as "始终教育", "AOE Experience Board" as "始终教育经验分享板", and "Bible" as "书集".',
  '- In Traditional Chinese (zh-TW): use natural Taiwan wording (zh-Hant-TW); translate "AOE" / "Alpha Omega Education" as "始終教育", "AOE Experience Board" as "始終教育經驗分享板", and "Bible" as "書集". Always use the friendly, informal "你" (plural "你們") when addressing readers, like a friend talking. Never use "您".',
  '- Translate every ordinary word, including words next to brand names, such as "run by". Preserving a brand never means copying the whole sentence.',
  '- Write each translation only in its requested target language. For Japanese, use natural Japanese, with kana where appropriate, and translate "AOE experience board" as "AOE 体験ボード". Never save or return an untranslated fallback.',
  '- Keep member names, links, numbers, emoji, {placeholders}, and formatting unchanged.',
].join("\n");

/** Only include Chinese-specific glossary entries when a requested target is that Chinese language. */
export function translationGlossaryFor(targetLangs: readonly string[]): string {
  const normalized = targetLangs.map((l) => l.trim().toLowerCase().replace(/_/g, "-"));
  return TRANSLATION_GLOSSARY_RULES.split("\n").filter((line) => {
    if (line.startsWith("- In Simplified Chinese")) return normalized.includes("zh-cn") || normalized.includes("zh");
    if (line.startsWith("- In Traditional Chinese")) return normalized.includes("zh-tw");
    return true;
  }).join("\n");
}

/** Upper bound on translated content length (rejects runaway additions/explanations). */
export function maxContentTranslatedLength(sourceText: string, targetLang?: string): number {
  const base = targetLang ? targetLang.trim().toLowerCase().replace(/_/g, "-").split("-")[0] : "";
  // Chinese, Japanese and Korean characters carry more meaning per character than
  // an alphabet does. Count that expansion, and still reject runaway additions.
  let extra = 0;
  if (!["zh", "ja", "ko"].includes(base)) {
    const dense = sourceText.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu) ?? [];
    extra = dense.length * 3.5;
  }
  return Math.max(Math.round(sourceText.length * 2.5 + extra) + 120, 200);
}

/** Start each 15-minute period at a different language so later languages are not starved. */
export function rotateUiLanguages<T>(languages: readonly T[], maxChunks: number, now: number = Date.now()): T[] {
  if (languages.length <= 1) return [...languages];
  const period = Math.floor(now / (15 * 60 * 1000));
  const step = Math.max(1, Math.floor(maxChunks));
  const start = (period * step) % languages.length;
  return [...languages.slice(start), ...languages.slice(0, start)];
}

export interface TranslationFailure {
  kind: "content" | "ui";
  itemType?: string;
  itemId?: string;
  field?: string;
  key?: string;
  lang: string;
  reason: string;
  detail: string;
}

export interface TranslationWarning {
  id: string;
  lang: string;
  field: string;
  reason: "possibly_incomplete";
}

/** Record saved translations that may be incomplete, without logging any content. */
export function logTranslationWarning(warning: TranslationWarning): void {
  console.warn("Translation possibly incomplete:", JSON.stringify({
    id: warning.id, lang: warning.lang, field: warning.field, reason: warning.reason,
  }));
}

export function logTranslationFailure(failure: TranslationFailure): void {
  console.warn("Translation queue item failed:", JSON.stringify(failure));
}

export interface ParsedMultiLang {
  source: string | null;
  translations: Map<string, string>;
}

/**
 * Parses a batched multi-language JSON reply of the form:
 * {"source":"en","translations":{"ja":"...","fr":"...",...}}
 */
export function parseMultiLangResponse(
  rawText: string,
  targetLangs: readonly string[],
): ParsedMultiLang | null {
  const start = rawText.indexOf("{");
  const end = rawText.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let parsed: { source?: unknown; translations?: unknown } | null = null;
  try {
    parsed = JSON.parse(rawText.slice(start, end + 1)) as { source?: unknown; translations?: unknown };
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || !parsed.translations || typeof parsed.translations !== "object") {
    return null;
  }
  const source = typeof parsed.source === "string" && parsed.source.trim() ? parsed.source.trim() : null;
  const want = new Set(targetLangs);
  const translations = new Map<string, string>();
  for (const [lang, val] of Object.entries(parsed.translations as Record<string, unknown>)) {
    if (!want.has(lang)) continue;
    if (typeof val !== "string") continue;
    const trimmed = val.trim();
    if (!trimmed) continue;
    // Keep long output here so the quality check can record the exact length failure.
    translations.set(lang, trimmed);
  }
  return { source, translations };
}

/**
 * Splits a list of target languages into batches so a single Gemini/Groq call
 * stays safely within maxTokens even for long posts.
 */
export function splitLangBatches(targetLangs: readonly string[], sourceChars: number): string[][] {
  if (targetLangs.length === 0) return [];
  const perBatch = sourceChars > 3500 ? 4 : sourceChars > 1500 ? 8 : targetLangs.length;
  const out: string[][] = [];
  for (let i = 0; i < targetLangs.length; i += perBatch) {
    out.push(targetLangs.slice(i, i + perBatch));
  }
  return out;
}

export interface RetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  shouldRetry?: (err: unknown) => boolean;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function isRetryableAiError(err: unknown): boolean {
  const status =
    err && typeof err === "object" && "status" in err && typeof (err as { status: unknown }).status === "number"
      ? (err as { status: number }).status
      : undefined;
  if (status === 429 || (status !== undefined && status >= 500)) return true;
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /429|rate limit|timeout|timed out|network|fetch failed|econnreset|503|502/i.test(msg);
}

/** Runs an async action with exponential backoff on transient/429 errors. */
export async function retryWithBackoff<T>(fn: () => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const maxRetries = opts.maxRetries ?? 2;
  const baseDelayMs = opts.baseDelayMs ?? 1500;
  const shouldRetry = opts.shouldRetry ?? isRetryableAiError;
  const sleep = opts.sleep ?? defaultSleep;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt >= maxRetries || !shouldRetry(err)) throw err;
      const delay = baseDelayMs * Math.pow(2, attempt);
      await sleep(delay);
    }
  }
  throw lastErr;
}
