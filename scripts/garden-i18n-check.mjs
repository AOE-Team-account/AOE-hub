import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
export const DEFAULT_DIR = path.join(root, "public/garden/i18n");
export const NEW_LANGUAGES = ["ar", "da", "nl", "fi", "fr", "de", "el", "he", "it", "ja", "ko", "nb", "pl", "pt", "es", "sv"];
export const LANGUAGES = ["en", "zh-CN", "zh-TW", ...NEW_LANGUAGES];

// Both original Chinese dictionaries contain this unused entry, which never had an English key.
const LEGACY_COPYRIGHT = { "zh-CN": "版权表单", "zh-TW": "版權表單" };

export const isObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const BRANDS = /(?:Alpha Omega Education|Alpha Omega|AOE Hub|AOE Team|AOEhub|AOE|Buzzora|DB-IP|Open-Meteo\.com|Open-Meteo)(?![A-Za-z0-9_])/g;
const PLACEHOLDERS = /\{\{\s*[\w.-]+\s*\}\}|\$?\{\s*[\w.-]+\s*\}|%(?:\d+\$)?[sdif]|%\([\w]+\)[sdif]/g;
const MARKUP = /<\/?[A-Za-z][^<>]*>/g;

const SCRIPTS = {
  ar: [/[\p{Script=Arabic}]/u, "Arabic"],
  he: [/[\p{Script=Hebrew}]/u, "Hebrew"],
  el: [/[\p{Script=Greek}]/u, "Greek"],
  ja: [/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u, "Japanese"],
  ko: [/[\p{Script=Hangul}]/u, "Korean"],
  "zh-CN": [/[\p{Script=Han}]/u, "Chinese"],
  "zh-TW": [/[\p{Script=Han}]/u, "Chinese"],
};

// Languages that attach grammatical endings directly to a brand name.
const BRAND_SUFFIXES = {
  fi: "n|a|ä|ta|tä|ia|iä|iin|in|seen|ssa|ssä|sta|stä|lla|llä|lta|ltä|lle|na|nä|ksi|tta|ttä|ineen|inensa|ni|si|nsa|nsä",
  da: "s",
  nb: "s|en|et",
  sv: "s|en|et|ets",
  de: "s",
  nl: "s",
  pl: "a|u|owi|em|ie|y|i|ą|ę|o|ów|om|ami|ach",
};

function brandPattern(lang) {
  const suffixes = own(BRAND_SUFFIXES, lang ?? "") ? BRAND_SUFFIXES[lang] : null;
  if (!suffixes) return BRANDS;
  const base = BRANDS.source.replace("(?![A-Za-z0-9_])", "");
  const ending = lang === "fi" ? "i?(?:" + suffixes + ")" : "(?:" + suffixes + ")";
  return new RegExp(base + "(?:" + ending + ")?(?![A-Za-z0-9_])", "g");
}

function brands(text, lang) {
  const counts = new Map();
  for (const m of text.matchAll(brandPattern(lang))) {
    if (m.index > 0 && /[A-Za-z0-9_]/.test(text[m.index - 1])) continue;
    const base = m[0].match(new RegExp(BRANDS.source.replace("(?![A-Za-z0-9_])", "")))[0];
    counts.set(base, (counts.get(base) ?? 0) + 1);
  }
  return counts;
}

function tokens(text, regex) {
  return [...text.matchAll(regex)].map((m) => m[0]).sort();
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function stripInvariant(text, lang) {
  return text
    .replace(brandPattern(lang), " ")
    .replace(PLACEHOLDERS, " ")
    .replace(MARKUP, " ")
    .replace(/https?:\/\/\S+|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, " ")
    .replace(/\b(?:IP|AI)\b/g, " ");
}

export function maxTranslationLength(source, lang) {
  const length = [...source].length;
  const limit = Math.ceil(Math.max(length * 2, length + 24));
  // Romance languages often need a few more words for short headings.
  if (length <= 40 && ["fr", "es", "it", "pt"].includes(lang)) {
    return Math.max(limit, length + 32);
  }
  return limit;
}

const APP_BOARDS = JSON.parse(fs.readFileSync(path.join(root, "scripts/tests/fixtures/app-board-names.json"), "utf8"));
const BOARD_TABS = { board1: "tabs.experience", board2: "tabs.files", board3: "tabs.buzzora" };
const BOARD_SOURCES = {
  board1: { pattern: /\bAOE\s+experience\s+board\b/iu, canonical: "AOE" },
  board3: { pattern: /\bBuzzora\s+Board\b/iu, canonical: "Buzzora" },
};

export function checkAppBoardNames(lang, dictionary) {
  const errors = [];
  for (const [key, tab] of Object.entries(BOARD_TABS)) {
    // Documented exceptions, including the corrected Finnish name, are in the snapshot.
    const exception = APP_BOARDS.exceptions?.[lang]?.[key];
    const expected = exception ? exception.garden : APP_BOARDS.names?.[lang]?.[tab];
    if (typeof expected !== "string" || !expected) {
      errors.push(key + ": app board name is missing from the snapshot");
    } else if (dictionary?.[key] !== expected) {
      errors.push(key + ": board name differs from the app (" + JSON.stringify(dictionary?.[key]) + " != " + JSON.stringify(expected) + ")");
    }
  }
  return errors;
}

// Some app board names spell a brand differently. Allow only those exact app names.
function brandTextWithAppBoards(lang, value, source) {
  let result = value;
  for (const [key, board] of Object.entries(BOARD_SOURCES)) {
    if (!board.pattern.test(source)) continue;
    const name = APP_BOARDS.names?.[lang]?.[BOARD_TABS[key]];
    if (!name) continue;
    const found = brands(name, lang);
    if ((found.get(board.canonical) ?? 0) !== 1 || found.size !== 1) result = result.split(name).join(board.canonical);
  }
  return result;
}

export function validateDictionary(lang, dictionary, english, options = {}) {
  const errors = [];
  const add = (key, reason) => errors.push({ key, reason });
  if (!LANGUAGES.includes(lang)) {
    add("(file)", "unknown language " + lang);
    return errors;
  }
  if (!isObject(dictionary)) {
    add("(file)", "dictionary must be a JSON object");
    return errors;
  }
  for (const [key, value] of Object.entries(dictionary)) {
    if (!own(english, key)) {
      if (options.allowLegacy && key === "copyright" && own(LEGACY_COPYRIGHT, lang) && value === LEGACY_COPYRIGHT[lang]) continue;
      add(key, "unknown key");
      continue;
    }
    for (const reason of validateString(lang, key, value, english[key])) add(key, reason);
  }
  return errors;
}

export function validateString(lang, key, value, source) {
  const errors = [];
  if (typeof value !== "string" || !value.trim()) return ["translation must be a non-empty string"];
  if (lang === "en") return value === source ? [] : ["English value differs from the source"];
  // The page title is the site's bilingual brand name and may stay exactly as written.
  if (key === "pageTitle" && source === "AOEhub · 始終教育" && value === source) return [];

  if (!same(tokens(source, PLACEHOLDERS), tokens(value, PLACEHOLDERS))) errors.push("placeholders changed");
  if (!same(tokens(source, MARKUP), tokens(value, MARKUP))) errors.push("markup changed");

  const expected = brands(source);
  const actual = brands(brandTextWithAppBoards(lang, value, source), lang);
  for (const [brand, count] of expected) {
    let found = actual.get(brand) ?? 0;
    if (lang === "zh-CN" || lang === "zh-TW") {
      const chinese = lang === "zh-CN" ? "始终教育" : "始終教育";
      if (brand === "AOE" || brand === "AOEhub" || brand === "Alpha Omega Education") {
        found += value.split(chinese).length - 1;
      }
    }
    if (found < count) errors.push("brand name missing or changed: " + brand);
  }
  for (const [brand, count] of actual) {
    if (count > (expected.get(brand) ?? 0)) errors.push("unexpected or duplicated brand name: " + brand);
  }
  if (/AlphaOmega/.test(value)) errors.push("Alpha Omega must keep its space");

  if (lang === "zh-TW" && value.includes("您")) errors.push("zh-TW must use 你 instead of 您");
  if (lang === "zh-CN" && value.includes("您")) errors.push("Chinese must use 你 instead of 您");
  if (lang === "ja" && /AOE\s+experience\s+board/i.test(source) && !value.includes("AOE 体験ボード")) {
    errors.push("Japanese board name must be AOE 体験ボード");
  }

  const limit = maxTranslationLength(source, lang);
  if ([...value].length > limit) errors.push("translation is too long (" + [...value].length + " > " + limit + " characters)");

  const sourceRest = stripInvariant(source);
  const valueRest = stripInvariant(value, lang);
  const letters = valueRest.match(/\p{L}/gu) ?? [];
  const sourceLetters = sourceRest.match(/\p{L}/gu) ?? [];

  if (SCRIPTS[lang]) {
    const [script, name] = SCRIPTS[lang];
    if (letters.length) {
      const matching = letters.filter((c) => script.test(c)).length;
      const other = letters.length - matching;
      const weight = ["ja", "ko", "zh-CN", "zh-TW"].includes(lang) ? 4 : 1;
      if (matching === 0 || matching * weight < other * 0.8) errors.push("text is not written in " + name);
    } else if (sourceLetters.length) {
      errors.push("text is not written in " + name);
    }
    if (lang === "he" && /[\p{Script=Arabic}\p{Script=Han}]/u.test(valueRest)) errors.push("Hebrew text contains another script");
    if (lang === "ar" && /[\p{Script=Hebrew}\p{Script=Han}]/u.test(valueRest)) errors.push("Arabic text contains another script");
    if (lang === "ja" && /[\p{Script=Hangul}\p{Script=Arabic}\p{Script=Hebrew}]/u.test(valueRest)) errors.push("Japanese text contains another script");
    if (["zh-CN", "zh-TW"].includes(lang) && /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(valueRest)) {
      errors.push("Chinese text contains another script");
    }
  } else {
    const latin = letters.filter((c) => /\p{Script=Latin}/u.test(c)).length;
    if (latin < letters.length) errors.push("text contains a script that " + lang + " does not use");
    if (!letters.length && sourceLetters.length) errors.push("translation contains no letters");
  }

  if (/\bboard\b/i.test(source)) {
    // German and similar compounds such as "Datei-Board" translate the preceding word.
    // A separate English "Board", or an unchanged English board name, is not translated.
    const separate = /(?:^|[^\p{L}\p{N}-])board(?:s)?(?![\p{L}\p{N}-])/iu;
    const englishName = /\b(?:experience|file|buzzora|aoe|aoehub)[\s-]+boards?\b/iu;
    const capitalized = [...value.matchAll(/(?:^|[^\p{L}\p{N}-])Boards?(?![\p{L}\p{N}-])/gu)].length > 0;
    const lowercase = [...value.matchAll(new RegExp(separate.source, "giu"))].length > 0;
    if (capitalized || lowercase || englishName.test(value)) {
      errors.push("board name still contains the English word Board");
    }
  }

  const normalized = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const words = normalized(sourceRest).split(" ").filter(Boolean);
  if (words.length >= 2 && normalized(sourceRest) === normalized(valueRest)) {
    errors.push("text is still the English source");
  }
  return errors;
}

export function checkDirectory(dir = DEFAULT_DIR) {
  const errors = [];
  let english;
  try {
    english = JSON.parse(fs.readFileSync(path.join(dir, "en.json"), "utf8"));
  } catch (err) {
    return { errors: ["en.json: " + err.message], files: 0 };
  }
  if (!isObject(english)) return { errors: ["en.json: dictionary must be a JSON object"], files: 0 };
  for (const [key, value] of Object.entries(english)) {
    if (typeof value !== "string" || !value.trim()) errors.push("en.json: " + key + ": source must be a non-empty string");
  }
  let files = 0;
  for (const file of fs.readdirSync(dir).sort()) {
    if (file.startsWith("._") || file === ".DS_Store") continue;
    if (!file.endsWith(".json")) {
      errors.push(file + ": unexpected file");
      continue;
    }
    const lang = file.slice(0, -5);
    if (!LANGUAGES.includes(lang)) {
      errors.push(file + ": unknown language");
      continue;
    }
    files++;
    if (lang === "en") continue;
    try {
      const dictionary = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
      for (const e of validateDictionary(lang, dictionary, english, { allowLegacy: true })) {
        errors.push(file + ": " + e.key + ": " + e.reason);
      }
    } catch (err) {
      errors.push(file + ": " + err.message);
    }
  }
  if (path.resolve(dir) === path.resolve(DEFAULT_DIR)) {
    for (const lang of LANGUAGES) {
      try {
        const dictionary = JSON.parse(fs.readFileSync(path.join(dir, lang + ".json"), "utf8"));
        for (const error of checkAppBoardNames(lang, dictionary)) errors.push(lang + ".json: " + error);
      } catch (err) {
        errors.push(lang + ".json: " + err.message);
      }
    }
  }
  return { errors, files };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const result = checkDirectory();
  if (result.errors.length) {
    for (const error of result.errors) console.error(error);
    console.error("garden-i18n: " + result.errors.length + " error(s)");
    process.exitCode = 1;
  } else {
    console.log("garden-i18n ok: " + result.files + " language file(s)");
  }
}
