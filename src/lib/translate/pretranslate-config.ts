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
  'Glossary (must follow strictly):',
  '- Keep "AOE Hub" and "AOEhub" unchanged in English.',
  '- In Simplified Chinese (zh-CN): translate "AOE" / "Alpha Omega Education" as "始终教育", "AOE Experience Board" as "始终教育经验分享板", and "Bible" as "书集".',
  '- In Traditional Chinese (zh-TW): use natural Taiwan wording (zh-Hant-TW); translate "AOE" / "Alpha Omega Education" as "始終教育", "AOE Experience Board" as "始終教育經驗分享板", and "Bible" as "書集".',
  '- Keep member names, links, numbers, emoji, {placeholders}, and formatting unchanged.',
].join("\n");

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
  sourceText: string,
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
  const maxLen = sourceText.length * 5 + 300;
  const want = new Set(targetLangs);
  const translations = new Map<string, string>();
  for (const [lang, val] of Object.entries(parsed.translations as Record<string, unknown>)) {
    if (!want.has(lang)) continue;
    if (typeof val !== "string") continue;
    const trimmed = val.trim();
    if (!trimmed || trimmed.length > maxLen) continue;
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
