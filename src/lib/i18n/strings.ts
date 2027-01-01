import en from "./en.json";

// The hub's interface text. English is the master and fallback: every key lives
// in en.json, and zh-CN / zh-TW are loaded on demand by locale so visitors only
// download the language they actually use. Every other language is added
// automatically by AI and kept in the database (see the i18n API).

export type UiKey = keyof typeof en;
export type Table = Record<UiKey, string>;

export const EN_TABLE: Table = en;

export const STATIC_LANGUAGES = ["en", "zh-CN", "zh-TW"] as const;
export type StaticLanguage = (typeof STATIC_LANGUAGES)[number];

export function isStaticLanguage(code: string): code is StaticLanguage {
  return (STATIC_LANGUAGES as readonly string[]).includes(code);
}

/** Dynamically loads one static locale table (split into its own chunk by the bundler). */
export async function loadStaticTable(lang: StaticLanguage): Promise<Table> {
  if (lang === "en") return EN_TABLE;
  if (lang === "zh-CN") return (await import("./zh-CN.json")).default as Table;
  return (await import("./zh-TW.json")).default as Table;
}

export type TParams = Record<string, string | number>;

export function format(template: string, params?: TParams): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => (name in params ? String(params[name]) : whole));
}

/** Looks a key up in a language, falling back to English. */
export function translateKey(table: Partial<Table> | undefined, key: UiKey, params?: TParams): string {
  return format(table?.[key] ?? EN_TABLE[key], params);
}

export const LANGUAGE_NAMES: Record<StaticLanguage, string> = {
  en: "English",
  "zh-CN": "中文（简体）",
  "zh-TW": "中文（繁體）",
};

/** Maps a browser language such as "zh-HK" or "en-GB" to one of the three written languages, if any. */
export function matchStaticLanguage(browserTag: string): StaticLanguage | null {
  const tag = browserTag.toLowerCase();
  if (tag.startsWith("zh")) {
    if (/hant|tw|hk|mo/.test(tag)) return "zh-TW";
    return "zh-CN";
  }
  if (tag.startsWith("en")) return "en";
  return null;
}

const RTL = new Set(["ar", "he", "fa", "ur", "ps", "sd", "yi", "dv", "ug"]);

/** Languages written right to left. */
export function textDirection(code: string): "rtl" | "ltr" {
  return RTL.has(code.toLowerCase().split("-")[0]) ? "rtl" : "ltr";
}
