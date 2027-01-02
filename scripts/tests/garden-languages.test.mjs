import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (file) => fs.readFileSync(root + file, "utf8");

function loadTs(file) {
  const mod = { exports: {} };
  const js = ts.transpileModule(read(file), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  new Function("require", "module", "exports", js)((id) => {
    if (id === "./language-choice" || id === "./language-switch") return {};
    throw new Error("Unexpected import " + id);
  }, mod, mod.exports);
  return mod.exports;
}

const appCode = (code) => ({ "zh-Hans": "zh-CN", "zh-Hant": "zh-TW" })[code] ?? code;
function gardenOptions() {
  const html = read("public/garden/index.html");
  const select = html.match(/<select id="header-language"[^>]*>([\s\S]*?)<\/select>/);
  assert.ok(select, "garden language menu exists");
  return [...select[1].matchAll(/<option\b([^>]*)>([^<]*)<\/option>/g)].map((m) => {
    const value = m[1].match(/\bvalue="([^"]+)"/)?.[1];
    const lang = m[1].match(/\blang="([^"]+)"/)?.[1];
    return { value, lang, label: m[2] };
  });
}

function appLanguages() {
  const config = loadTs("src/lib/translate/pretranslate-config.ts");
  const source = read("src/lib/i18n/strings.ts");
  const staticMatch = source.match(/export const STATIC_LANGUAGES = (\[[^\]]+\])/);
  assert.ok(staticMatch);
  const staticCodes = JSON.parse(staticMatch[1]);
  const namesSource = source.match(/export const LANGUAGE_NAMES[^=]*= (\{[\s\S]*?\});/);
  assert.ok(namesSource);
  const names = vm.runInNewContext("(" + namesSource[1] + ")");

  // The app puts its three written languages first, then the ready AI languages
  // ordered by their English names, as returned for the app's language switcher.
  const ui = read("src/lib/translate/ui-languages.ts");
  assert.match(ui, /\.from\("ui_languages"\)\.select\("code, native_name"\)\.eq\("status", "ready"\)\.order\("english_name"\)/);
  assert.match(read("src/contexts/LanguageContext.tsx"), /const STATIC_OPTIONS: LanguageOption\[\] = STATIC_LANGUAGES\.map/);
  assert.match(read("src/contexts/LanguageContext.tsx"), /\[\.\.\.STATIC_OPTIONS, \.\.\.extra\]/);
  const ai = [...config.PRETRANSLATED_AI_LANGUAGES]
    .sort((a, b) => a.englishName < b.englishName ? -1 : a.englishName > b.englishName ? 1 : 0)
    .map((l) => ({ code: l.code, label: l.nativeName }));
  return [...Array.from(staticCodes, (code) => ({ code, label: names[code] })), ...ai];
}

test("garden language menu matches the app's 19 languages, order and names", () => {
  const expected = appLanguages();
  assert.equal(expected.length, 19);
  const options = gardenOptions();
  assert.deepEqual(options.map((o) => ({ code: appCode(o.value), label: o.label })), expected);
  for (const o of options) assert.equal(o.lang, o.value);
});

function page({ stored = {}, blocked = false, cookie = "" } = {}) {
  const site = read("public/garden/site.js");
  const start = site.indexOf("// One key for the whole site");
  const end = site.indexOf("for (const trigger of document.querySelectorAll", start);
  assert.ok(start >= 0 && end > start);
  const translationsStart = site.indexOf("const translations = {");
  const translationsEnd = site.indexOf("const textElements =", translationsStart);
  assert.ok(translationsStart >= 0 && translationsEnd > translationsStart);

  const storage = new Map(Object.entries(stored));
  const listeners = {};
  const text = { dataset: { copy: "skip" }, textContent: "Skip to content" };
  const attr = { "aria-label": "Language" };
  const label = { dataset: { label: "language" }, setAttribute(k, v) { attr[k] = v; }, getAttribute(k) { return attr[k]; } };
  const select = {
    options: gardenOptions(),
    value: "en",
    addEventListener(type, fn) { listeners[type] = fn; },
  };
  const document = {
    documentElement: {},
    title: "",
    cookie,
    cookieWrites: [],
  };
  let currentCookie = cookie;
  Object.defineProperty(document, "cookie", {
    get() { return currentCookie.split(";")[0]; },
    set(v) { document.cookieWrites.push(v); currentCookie = v; },
  });
  const context = {
    document, languageSelect: select,
    textElements: [text], labelElements: [label],
    english: { skip: "Skip to content", language: "Language" },
    dialog: { open: false },
    updateDialog() {}, updatePlayfulCopy() {}, syncMotion() {},
    localStorage: {
      getItem(k) { if (blocked) throw new Error("blocked"); return storage.has(k) ? storage.get(k) : null; },
      setItem(k, v) { if (blocked) throw new Error("blocked"); storage.set(k, String(v)); },
    },
  };
  vm.createContext(context);
  vm.runInContext(site.slice(translationsStart, translationsEnd) + "\n" + site.slice(start, end), context);
  return {
    document, storage, text, label: attr, select,
    choose(code) {
      const option = select.options.find((o) => appCode(o.value) === code);
      assert.ok(option, code);
      select.value = option.value;
      listeners.change();
    },
  };
}

test("every garden language is remembered and survives a reload", () => {
  const p = page();
  assert.equal(p.storage.has("aoehub.lang"), false);
  assert.equal(p.document.cookieWrites.length, 0);
  for (const { code } of appLanguages()) {
    p.choose(code);
    const rtl = code === "he" || code === "ar";
    assert.equal(p.storage.get("aoehub.lang"), code);
    assert.equal(p.document.cookie, "aoehub.lang=" + encodeURIComponent(code));
    assert.match(p.document.cookieWrites.at(-1), /; path=\/; max-age=31536000; samesite=lax$/);
    assert.equal(appCode(p.document.documentElement.lang), code);
    assert.equal(p.document.documentElement.dir, rtl ? "rtl" : "ltr", code);
    assert.equal(appCode(p.select.value), code);
    const chinese = code === "zh-CN" || code === "zh-TW";
    if (chinese) assert.notEqual(p.text.textContent, "Skip to content", code);
    else assert.equal(p.text.textContent, "Skip to content", code);

    const reloaded = page({ stored: Object.fromEntries(p.storage), cookie: p.document.cookie });
    assert.equal(reloaded.storage.get("aoehub.lang"), code);
    assert.equal(appCode(reloaded.select.value), code);
    assert.equal(reloaded.document.documentElement.dir, rtl ? "rtl" : "ltr");
    assert.equal(reloaded.document.cookieWrites.length, 0);
  }
  p.choose("he");
  p.choose("en");
  assert.equal(p.document.documentElement.dir, "ltr");
  assert.equal(p.document.documentElement.lang, "en");
});

test("garden restores cookie and old preferences and preserves other saved languages", () => {
  const cookieOnly = page({ cookie: "aoehub.lang=ar" });
  assert.equal(cookieOnly.select.value, "ar");
  assert.equal(cookieOnly.document.documentElement.dir, "rtl");
  assert.equal(cookieOnly.storage.get("aoehub.lang"), "ar");

  const blocked = page({ blocked: true, cookie: "aoehub.lang=he" });
  assert.equal(blocked.select.value, "he");
  blocked.choose("fr");
  assert.equal(blocked.document.cookie, "aoehub.lang=fr");
  assert.equal(blocked.document.documentElement.dir, "ltr");

  assert.equal(page({ stored: { "aoehub.language": "zh-Hant" } }).select.value, "zh-Hant");

  const added = page({ stored: { "aoehub.lang": "fa" } });
  assert.equal(added.storage.get("aoehub.lang"), "fa");
  assert.equal(added.document.documentElement.lang, "fa");
  assert.equal(added.document.documentElement.dir, "rtl");
  assert.equal(added.text.textContent, "Skip to content");
});

test("garden language menu uses no inline scripts or styles", () => {
  const html = read("public/garden/index.html");
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    assert.match(m[1], /\bsrc="\/garden\//);
    assert.equal(m[2].trim(), "");
  }
  assert.doesNotMatch(html, /<style\b|\sstyle\s*=|\son[a-z]+\s*=/i);
});
