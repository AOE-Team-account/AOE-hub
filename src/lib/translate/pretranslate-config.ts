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
  '- Keep the data providers "DB-IP" and "Open-Meteo.com" unchanged. "IP" and the "(AI)" marker may remain unchanged; the AI marker may also be written as "(IA)" or "(KI)" according to the target language.',
  '- The attribution credits "IP Geolocation by DB-IP" and "Weather data by Open-Meteo.com" may be translated or kept exactly as written.',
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

export function rtlRetryHint(targetLangs: readonly string[]): string {
  const bases = new Set(targetLangs.map((l) => l.trim().toLowerCase().replace(/_/g, "-").split("-")[0]));
  const hints: string[] = [];
  if (bases.has("he")) hints.push("The Hebrew translation (he) must use only Hebrew script. Do not mix in any Arabic letters, except words already present in the source. Check every word before answering.");
  if (bases.has("ar")) hints.push("The Arabic translation (ar) must use only Arabic script. Do not mix in any Hebrew letters, except words already present in the source. Check every word before answering.");
  return hints.join("\n");
}

export const STRICT_JSON_RETRY = "Return exactly one valid JSON object in the requested shape. Do not use Markdown code fences, plain text, explanations, or any text before or after the JSON. Escape all quotation marks and line breaks inside JSON strings.";

function balancedObjectEnd(text: string, start: number, budget?: { remaining: number; exceeded: boolean }): number {
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    if (budget && budget.remaining-- <= 0) {
      budget.exceeded = true;
      return -1;
    }
    const c = text[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return i;
  }
  return -1;
}

function responseBody(rawText: string): string {
  let text = rawText.replace(/^\uFEFF/, "").trim();
  const fence = text.match(/^```(?:json|text|plaintext)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i);
  if (fence) text = fence[1].trim();
  return text;
}

/** Extract one complete object; never recover a nested fragment from a truncated reply. */
export function extractTranslationObject(rawText: string): Record<string, unknown> | null {
  if (typeof rawText !== "string") return null;
  const text = responseBody(rawText);
  const start = text.indexOf("{");
  if (start < 0) return null;
  const arrayStart = text.indexOf("[");
  if (arrayStart >= 0 && arrayStart < start) return null;
  const end = balancedObjectEnd(text, start);
  if (end < 0) return null;
  try {
    const value: unknown = JSON.parse(text.slice(start, end + 1));
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    // Bound the total work while keeping each candidate's independent scan.
    // Fail closed if unusually complex trailing text uses up this budget.
    const budget: { remaining: number; exceeded: boolean } = { remaining: Math.max(4000, (text.length - end) * 8), exceeded: false };
    const lastClose = text.lastIndexOf("}");
    for (let i = text.indexOf("{", end + 1); i >= 0 && i < lastClose; i = text.indexOf("{", i + 1)) {
      const nextEnd = balancedObjectEnd(text, i, budget);
      if (budget.exceeded) return null;
      if (nextEnd < 0) continue;
      try {
        const other: unknown = JSON.parse(text.slice(i, nextEnd + 1));
        if (other && typeof other === "object" && Object.keys(other).length > 1) return null;
        if (other && typeof other === "object" && Object.keys(other).some((k) =>
          ["translations", "items", "source", "title", "translation", "refusal", "refused", "error"].includes(k) ||
          /^[a-z]{2,3}(?:-[A-Za-z0-9]+)?$/.test(k))) return null;
      } catch {
        // Other trailing commentary does not change the first complete response.
      }
    }
    return value as Record<string, unknown>;
  } catch {
    return null;
  }
}

const PLAIN_TITLE_SCRIPT: Record<string, RegExp> = {
  he: /\p{Script=Hebrew}/u,
  ar: /\p{Script=Arabic}/u,
  ja: /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u,
  zh: /\p{Script=Han}/u,
  ko: /\p{Script=Hangul}/u,
  el: /\p{Script=Greek}/u,
  ru: /\p{Script=Cyrillic}/u,
};

/** A plain-text answer is usable only for one title in one requested language. */
export function plainTranslatedTitle(rawText: string, lang: string): string | null {
  if (typeof rawText !== "string" || typeof lang !== "string") return null;
  let text = responseBody(rawText);
  if (!text || text.length > 1000) return null;
  if ([...text].some((c) => {
    const n = c.codePointAt(0) ?? 0;
    return n < 32 || n === 127 || n === 0xfffd || (n >= 0x202a && n <= 0x202e) || (n >= 0x2066 && n <= 0x2069);
  })) return null;
  if (/[\r\n{}\[\]<>]/.test(text) || text.includes(String.fromCharCode(96))) return null;
  if (!/\p{L}/u.test(text)) return null;
  if (/^(?:null|undefined|nan|none|n\/a|error|failed|failure|ok|not json|internal server error|bad request|too many requests|service unavailable)[.!]?$/i.test(text)) return null;
  if (/^(?:as an ai\b|sorry\b|i(?:'m| am) sorry\b|i (?:cannot|can't|can’t|am unable)\b|we (?:cannot|can't)\b|here is\b|here's\b|error\s*:|translation\s*:|translated title\s*:|title\s*:)/i.test(text)) return null;
  if (/^["']?[\w.-]+["']?\s*:\s*["']/.test(text)) return null;
  if (text.startsWith('"') && text.endsWith('"') && text.length > 2) {
    try {
      const decoded: unknown = JSON.parse(text);
      if (typeof decoded !== "string") return null;
      return plainTranslatedTitle(decoded, lang);
    } catch { return null; }
  }
  if (text.startsWith("“") && text.endsWith("”")) {
    text = text.slice(1, -1).trim();
  }
  if (/["“”]/.test(text[0] ?? "") || /["“”]$/.test(text)) return null;
  const script = PLAIN_TITLE_SCRIPT[lang.toLowerCase().split(/[-_]/)[0]];
  if (!text || (script && !script.test(text))) return null;
  return text;
}

/**
 * Parses a batched multi-language JSON reply of the form:
 * {"source":"en","translations":{"ja":"...","fr":"...",...}}
 */
export function parseMultiLangResponse(
  rawText: string,
  targetLangs: readonly string[],
  options?: { field?: string } | string,
): ParsedMultiLang | null {
  const singleTitle = typeof options === "object" && options?.field === "title" && targetLangs.length === 1;
  const parsed = extractTranslationObject(rawText);
  if (parsed && (parsed.refusal || parsed.refused === true || parsed.error)) return null;

  let values: unknown = parsed?.translations;
  if (singleTitle && parsed && values === undefined) {
    const keys = Object.keys(parsed).filter((k) => k !== "source");
    if (keys.length === 1 && [targetLangs[0], "title", "translation"].includes(keys[0])) {
      values = { [targetLangs[0]]: parsed[keys[0]] };
    }
  }
  if (singleTitle && !parsed) {
    const title = plainTranslatedTitle(rawText, targetLangs[0]);
    return title ? { source: null, translations: new Map([[targetLangs[0], title]]) } : null;
  }
  if (!parsed || !values || typeof values !== "object" || Array.isArray(values)) return null;
  const source = typeof parsed.source === "string" && parsed.source.trim() ? parsed.source.trim() : null;
  const want = new Set(targetLangs);
  const translations = new Map<string, string>();
  for (const [lang, val] of Object.entries(values as Record<string, unknown>)) {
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

/** Shared by every attempt to translate one item field or one batch. */
export interface TranslationAttempts {
  providers: string[];
  calls: number;
  maxCalls: number;
  exhausted: boolean;
}

export function newTranslationAttempts(): TranslationAttempts {
  return { providers: [], calls: 0, maxCalls: 3, exhausted: false };
}
