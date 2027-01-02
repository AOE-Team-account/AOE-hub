// Usage: node scripts/garden-i18n-import.mjs [--dry-run] [file|-]
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DEFAULT_DIR, LANGUAGES, isObject, validateString } from "./garden-i18n-check.mjs";

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

function parseObject(raw) {
  try {
    return JSON.parse(raw);
  } catch (original) {
    // Normalize smart quotes used as JSON delimiters, keeping quotes inside values.
    const normalized = raw
      .replace(/([{\[,:]\s*)[“”„]/g, '$1"')
      .replace(/[“”](\s*[,}:\]])/g, '"$1');
    try {
      return JSON.parse(normalized);
    } catch {
      throw original;
    }
  }
}

/** Read every JSON object, ignoring surrounding Slack text and code fences. */
export function parsePaste(input) {
  const text = String(input).replace(/^\uFEFF/, "");
  const objects = [];
  const errors = [];
  let i = 0;
  while (i < text.length) {
    const start = text.indexOf("{", i);
    if (start < 0) break;
    let depth = 0;
    let quote = null;
    let escaped = false;
    let end = -1;
    const smart = /^\{\s*[“„]/.test(text.slice(start, start + 40));
    for (let j = start; j < text.length; j++) {
      const c = text[j];
      if (quote) {
        if (escaped) escaped = false;
        else if (c === "\\") escaped = true;
        else if (quote === '"' && c === '"') quote = null;
        else if (quote === "“" && (c === "”" || c === "“") && /^\s*[,}:\]]/.test(text.slice(j + 1, j + 40))) quote = null;
        continue;
      }
      if (c === '"') quote = '"';
      else if (smart && (c === "“" || c === "„")) quote = "“";
      else if (c === "{") depth++;
      else if (c === "}") {
        depth--;
        if (depth === 0) {
          end = j;
          break;
        }
      }
    }
    if (end < 0) {
      const rest = text.slice(start + 1);
      const next = rest.search(/\n\s*\{\s*["“](?:ar|da|nl|fi|fr|de|el|he|it|ja|ko|nb|pl|pt|es|sv|zh-CN|zh-TW|en)["”]\s*:/);
      errors.push({ language: null, key: "(input)", reason: "incomplete JSON object near character " + (start + 1) });
      if (next < 0) break;
      i = start + 1 + next;
      continue;
    }
    try {
      objects.push(parseObject(text.slice(start, end + 1)));
    } catch (err) {
      errors.push({ language: null, key: "(input)", reason: "invalid JSON object near character " + (start + 1) + ": " + err.message });
    }
    i = end + 1;
  }
  if (!objects.length && !errors.length) errors.push({ language: null, key: "(input)", reason: "no JSON objects found" });
  return { objects, errors };
}

export function importTranslations(input, { dir = DEFAULT_DIR, dryRun = false } = {}) {
  const english = JSON.parse(fs.readFileSync(path.join(dir, "en.json"), "utf8"));
  if (!isObject(english)) throw new Error("en.json must be a JSON object");
  const parsed = parsePaste(input);
  const failures = [...parsed.errors];
  const languages = new Map();

  for (const object of parsed.objects) {
    for (const [lang, entries] of Object.entries(object)) {
      if (!LANGUAGES.includes(lang) || lang === "en") {
        failures.push({ language: lang, key: "(language)", reason: lang === "en" ? "English source cannot be imported" : "unknown language" });
        continue;
      }
      if (!isObject(entries)) {
        failures.push({ language: lang, key: "(language)", reason: "language value must be a JSON object" });
        continue;
      }
      if (!languages.has(lang)) {
        const file = path.join(dir, lang + ".json");
        let existing = {};
        if (fs.existsSync(file)) {
          existing = JSON.parse(fs.readFileSync(file, "utf8"));
          if (!isObject(existing)) throw new Error(lang + ".json must be a JSON object; nothing was imported");
        }
        languages.set(lang, { file, merged: { ...existing }, accepted: new Set(), failed: 0 });
      }
      const state = languages.get(lang);
      for (const [key, value] of Object.entries(entries)) {
        const reasons = own(english, key) ? validateString(lang, key, value, english[key]) : ["unknown key"];
        if (reasons.length) {
          state.failed++;
          for (const reason of reasons) failures.push({ language: lang, key, reason });
        } else {
          state.merged[key] = value;
          state.accepted.add(key);
        }
      }
    }
  }

  const summary = [];
  for (const [lang, state] of languages) {
    const ordered = {};
    for (const key of Object.keys(english)) {
      if (own(state.merged, key)) ordered[key] = state.merged[key];
    }
    for (const [key, value] of Object.entries(state.merged)) {
      if (!own(ordered, key)) {
        Object.defineProperty(ordered, key, { value, enumerable: true, writable: true, configurable: true });
      }
    }
    if (state.accepted.size > 0 && !dryRun) {
      const temp = state.file + ".tmp";
      fs.writeFileSync(temp, JSON.stringify(ordered, null, 2) + "\n");
      fs.renameSync(temp, state.file);
    }
    const total = Object.keys(english).filter((key) => own(ordered, key)).length;
    summary.push({
      language: lang,
      accepted: state.accepted.size,
      failed: state.failed,
      total,
      missing: Object.keys(english).length - total,
    });
  }
  return { summary, failures, dryRun };
}

export function printResult(result, log = console.log) {
  if (result.dryRun) log("Dry run: no files written.");
  for (const s of result.summary) {
    log(s.language + ": " + s.accepted + " accepted, " + s.failed + " failed; " + s.total + " translated, " + s.missing + " missing (English fallback)");
  }
  for (const f of result.failures) {
    log("FAIL " + (f.language ? f.language + " " : "") + f.key + ": " + f.reason);
  }
}

function main() {
  let dryRun = false;
  let file = null;
  for (const arg of process.argv.slice(2)) {
    if (arg === "--dry-run") dryRun = true;
    else if (arg === "--help" || arg === "-h") {
      console.log("Usage: node scripts/garden-i18n-import.mjs [--dry-run] [file|-]\nReads pasted JSON from a file or standard input.");
      return;
    } else if (arg.startsWith("-") && arg !== "-") throw new Error("Unknown option: " + arg);
    else if (file !== null) throw new Error("Pass only one file, or use standard input");
    else file = arg;
  }
  if ((file === null || file === "-") && process.stdin.isTTY) console.error("Paste the translations, then press Ctrl-D.");
  const input = fs.readFileSync(file === null || file === "-" ? 0 : file, "utf8");
  const result = importTranslations(input, { dryRun });
  printResult(result);
  if (result.failures.length) process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    main();
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
