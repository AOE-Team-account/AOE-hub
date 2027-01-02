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

function element(dataset = {}, textContent = "") {
  const attrs = new Map();
  return {
    dataset, textContent,
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    hasAttribute(k) { return attrs.has(k); },
    removeAttribute(k) { attrs.delete(k); },
  };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

async function page({ stored = {}, blocked = false, cookie = "" } = {}) {
  const site = read("public/garden/site.js");
  const start = site.indexOf("// One key for the whole site");
  const end = site.indexOf("for (const trigger of document.querySelectorAll", start);
  assert.ok(start >= 0 && end > start);
  const translationsStart = site.indexOf("const translations = {");
  const translationsEnd = site.indexOf("const textElements =", translationsStart);
  assert.ok(translationsStart >= 0 && translationsEnd > translationsStart);

  const storage = new Map(Object.entries(stored));
  const listeners = {};
  const text = element({ copy: "skip" }, "Skip to content");
  const second = element({ copy: "detail" }, "Explore together.");
  const labelElement = element({ label: "language" });
  labelElement.setAttribute("aria-label", "Language");
  const attr = new Proxy({}, {
    get(_, k) { return labelElement.getAttribute(String(k)); },
    set(_, k, v) { labelElement.setAttribute(String(k), v); return true; },
  });
  const dynamic = element();
  const holder = element();
  holder.querySelectorAll = () => [text, second];
  const select = {
    options: gardenOptions(),
    value: "en",
    addEventListener(type, fn) { listeners[type] = fn; },
  };
  const document = {
    documentElement: {},
    title: "",
    querySelector(selector) { return selector === "#walk-dialog-title" ? dynamic : null; },
    querySelectorAll(selector) { return selector === ".hero-browse, .cookie-notice p" ? [holder] : []; },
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
    textElements: [text, second], labelElements: [labelElement],
    english: { skip: "Skip to content", detail: "Explore together.", language: "Language" },
    geoCredits: [], descriptionElements: [],
    fetch: async (url) => {
      const match = /^\/garden\/i18n\/([A-Za-z-]+)\.json$/.exec(url);
      assert.ok(match, url);
      const file = root + "public" + url;
      if (!fs.existsSync(file)) return { ok: false, status: 404 };
      return { ok: true, status: 200, json: async () => JSON.parse(fs.readFileSync(file, "utf8")) };
    },
    dialogTitle: null, dialogCopy: null, motionLabel: null, gardenCaption: null,
    activeDialog: "", motionPaused: false, reducedMotion: { matches: false }, gardenMessage: "skip",
    dialog: { open: false },
    updateDialog() {}, updatePlayfulCopy() {}, syncMotion() {},
    localStorage: {
      getItem(k) { if (blocked) throw new Error("blocked"); return storage.has(k) ? storage.get(k) : null; },
      setItem(k, v) { if (blocked) throw new Error("blocked"); storage.set(k, String(v)); },
    },
  };
  vm.createContext(context);
  vm.runInContext(site.slice(translationsStart, translationsEnd) + "\n" + site.slice(start, end), context);
  await settle();
  return {
    document, storage, text, second, dynamic, holder, context, label: attr, select,
    async apply(code) { await vm.runInContext("setLanguage(" + JSON.stringify(code) + ", false)", context); },
    translate(code, values) {
      context.extraTranslations = values;
      vm.runInContext("translations[" + JSON.stringify(code) + "] = extraTranslations", context);
      vm.runInContext("dictionaryCache.set(" + JSON.stringify(appCode(code)) + ", Promise.resolve(extraTranslations))", context);
    },
    async choose(code) {
      const option = select.options.find((o) => appCode(o.value) === code);
      assert.ok(option, code);
      select.value = option.value;
      listeners.change();
      await settle();
    },
  };
}

test("every garden language is remembered and survives a reload", async () => {
  const p = await page();
  assert.equal(p.storage.has("aoehub.lang"), false);
  assert.equal(p.document.cookieWrites.length, 0);
  for (const { code } of appLanguages()) {
    await p.choose(code);
    const rtl = code === "he" || code === "ar";
    assert.equal(p.storage.get("aoehub.lang"), code);
    assert.equal(p.document.cookie, "aoehub.lang=" + encodeURIComponent(code));
    assert.match(p.document.cookieWrites.at(-1), /; path=\/; max-age=31536000; samesite=lax$/);
    assert.equal(appCode(p.document.documentElement.lang), code);
    assert.equal(p.document.documentElement.dir, rtl ? "rtl" : "ltr", code);
    assert.equal(appCode(p.select.value), code);
    const file = root + "public/garden/i18n/" + code + ".json";
    const dictionary = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
    assert.equal(p.text.textContent, code === "en" ? "Skip to content" : (dictionary.skip ?? "Skip to content"), code);

    const reloaded = await page({ stored: Object.fromEntries(p.storage), cookie: p.document.cookie });
    assert.equal(reloaded.storage.get("aoehub.lang"), code);
    assert.equal(appCode(reloaded.select.value), code);
    assert.equal(reloaded.document.documentElement.dir, rtl ? "rtl" : "ltr");
    assert.equal(reloaded.document.cookieWrites.length, 0);
  }
  await p.choose("he");
  await p.choose("en");
  assert.equal(p.document.documentElement.dir, "ltr");
  assert.equal(p.document.documentElement.lang, "en");
});

test("garden restores cookie and old preferences", async () => {
  const cookieOnly = await page({ cookie: "aoehub.lang=ar" });
  assert.equal(cookieOnly.select.value, "ar");
  assert.equal(cookieOnly.document.documentElement.dir, "rtl");
  assert.equal(cookieOnly.storage.get("aoehub.lang"), "ar");

  const blocked = await page({ blocked: true, cookie: "aoehub.lang=he" });
  assert.equal(blocked.select.value, "he");
  await blocked.choose("fr");
  assert.equal(blocked.document.cookie, "aoehub.lang=fr");
  assert.equal(blocked.document.documentElement.dir, "ltr");

  assert.equal((await page({ stored: { "aoehub.language": "zh-Hant" } })).select.value, "zh-Hant");

});

test("garden language menu uses no inline scripts or styles", () => {
  const html = read("public/garden/index.html");
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    assert.match(m[1], /\bsrc="\/garden\//);
    assert.equal(m[2].trim(), "");
  }
  assert.doesNotMatch(html, /<style\b|\sstyle\s*=|\son[a-z]+\s*=/i);
});

test("English fallback content is left to right while Hebrew and Arabic translations stay right to left", async () => {
  const p = await page();
  for (const code of ["he", "ar"]) {
    await p.choose(code);
    assert.equal(p.document.documentElement.dir, "rtl");
    assert.equal(p.text.getAttribute("lang"), code);
    assert.equal(p.text.getAttribute("dir"), "rtl");
    assert.equal(p.second.getAttribute("lang"), "en");
    assert.equal(p.second.getAttribute("dir"), "ltr");
    assert.equal(p.label["dir"], null, "navigation labels must not reverse the page layout");

    const translation = code === "he" ? "דלג לתוכן." : "انتقل إلى المحتوى.";
    p.translate(code, { skip: translation });
    await p.apply(code);
    assert.equal(p.document.documentElement.lang, code);
    assert.equal(p.document.documentElement.dir, "rtl");
    assert.equal(p.text.textContent, translation);
    assert.equal(p.text.getAttribute("lang"), code);
    assert.equal(p.text.getAttribute("dir"), "rtl");
    assert.equal(p.second.getAttribute("dir"), "ltr");
    assert.equal(p.second.textContent, "Explore together.");

    await p.choose("zh-CN");
    assert.equal(p.text.getAttribute("lang"), "zh-Hans");
    assert.equal(p.text.getAttribute("dir"), "ltr");
    await p.choose("en");
    for (const e of [p.text, p.second, p.holder, p.dynamic]) {
      assert.equal(e.hasAttribute("lang"), false);
      assert.equal(e.hasAttribute("dir"), false);
    }
  }

  // Any attributes that already belonged to an element are restored.
  const original = await page();
  original.text.setAttribute("lang", "en");
  original.text.setAttribute("dir", "auto");
  await original.choose("he");
  await original.choose("en");
  assert.equal(original.text.getAttribute("lang"), "en");
  assert.equal(original.text.getAttribute("dir"), "auto");
});

test("small phone language menu has enough width for the full language names", () => {
  const css = read("public/garden/style.css");
  const html = read("public/garden/index.html");
  const block = css.match(/@media \(max-width: 360px\) \{\s*\.site-header \.header-inner[\s\S]*?\n\}/);
  assert.ok(block);
  const width = Number(block[0].match(/\.site-header \.language-picker select\s*\{\s*width:\s*(\d+)px/)?.[1]);
  // At 360 px the longest name needs about 78 px, plus padding, borders and the arrow.
  assert.ok(width >= 78 + 7 + 22 + 2 + 4, "closed language menu width: " + width);
  const narrow = css.match(/@media \(max-width: 359px\) \{([\s\S]*?)\n\}/);
  assert.ok(narrow, "narrow phones use a separate row for the controls");
  assert.match(narrow[1], /\.site-header \.header-controls\s*\{[^}]*grid-row:\s*2/);
  assert.match(narrow[1], /\.site-header \.main-nav\s*\{[^}]*grid-row:\s*3/);
  assert.doesNotMatch(html, /\sstyle\s*=/i);
});

test("a language saved only in local storage is copied to the app language cookie", async () => {
  const expected = (code) => "aoehub.lang=" + encodeURIComponent(code) + "; path=/; max-age=31536000; samesite=lax";
  assert.match(read("src/contexts/LanguageContext.tsx"), /path=\/; max-age=\$\{60 \* 60 \* 24 \* 365\}; samesite=lax/);
  for (const { code } of appLanguages()) {
    const p = await page({ stored: { "aoehub.lang": code } });
    assert.deepEqual(p.document.cookieWrites, [expected(code)]);
    assert.equal(appCode(p.select.value), code);
  }
  const legacy = await page({ stored: { "aoehub.language": "zh-Hant" } });
  assert.deepEqual(legacy.document.cookieWrites, [expected("zh-TW")]);
  assert.equal(legacy.storage.get("aoehub.lang"), "zh-TW");

  const same = await page({ stored: { "aoehub.lang": "he" }, cookie: "aoehub.lang=he" });
  assert.equal(same.document.cookieWrites.length, 0);
  const fresh = await page();
  assert.equal(fresh.document.cookieWrites.length, 0);
  assert.equal(fresh.storage.size, 0);
});

test("unknown or invalid saved languages show English and correct storage and cookie", async () => {
  for (const value of ["xx", "uk", "fa", "", "not a language", "__proto__", "constructor", "toString"]) {
    const cases = [
      { stored: { "aoehub.lang": value } },
      { stored: { "aoehub.lang": value }, cookie: "aoehub.lang=" + encodeURIComponent(value) },
      { cookie: "aoehub.lang=" + encodeURIComponent(value), blocked: false },
      { stored: { "aoehub.language": value } },
    ];
    for (const options of cases) {
      const p = await page(options);
      assert.equal(p.select.value, "en", value);
      assert.equal(p.document.documentElement.lang, "en", value);
      assert.equal(p.document.documentElement.dir, "ltr", value);
      assert.equal(p.text.textContent, "Skip to content");
      assert.equal(p.storage.get("aoehub.lang"), "en", value);
      assert.equal(p.document.cookie, "aoehub.lang=en", value);
    }
  }
  for (const options of [
    { cookie: "aoehub.lang=%E0%A4%A" },
    { stored: { "aoehub.lang": "xx" }, cookie: "aoehub.lang=zh-CN" },
  ]) {
    const p = await page(options);
    assert.equal(p.select.value, "en");
    assert.equal(p.storage.get("aoehub.lang"), "en");
    assert.equal(p.document.cookie, "aoehub.lang=en");
  }
  const blocked = await page({ blocked: true, cookie: "aoehub.lang=xx" });
  assert.equal(blocked.select.value, "en");
  assert.equal(blocked.document.cookie, "aoehub.lang=en");
});

test("garden dictionaries are cached and a slower earlier language cannot replace a newer choice", async () => {
  const p = await page();
  const requests = [];
  const original = p.context.fetch;
  let release;
  p.context.fetch = async (url, options) => {
    requests.push({ url, options });
    if (url.endsWith("/zh-CN.json")) await new Promise((resolve) => { release = resolve; });
    if (url.endsWith("/fr.json")) {
      return { ok: true, status: 200, json: async () => ({ skip: "<img src=x onerror=alert(1)>" }) };
    }
    return original(url, options);
  };
  const slow = p.apply("zh-CN");
  await settle();
  await p.apply("fr");
  assert.equal(p.text.textContent, "<img src=x onerror=alert(1)>");
  assert.equal(p.text.getAttribute("lang"), "fr");
  assert.equal(p.second.textContent, "Explore together.");
  assert.equal(p.second.getAttribute("lang"), "en");
  release();
  await slow;
  assert.equal(p.document.documentElement.lang, "fr");
  assert.equal(p.text.getAttribute("lang"), "fr");
  await p.apply("en");
  await p.apply("fr");
  await p.apply("zh-CN");
  await p.apply("he");
  await p.apply("en");
  await p.apply("he");
  const urls = requests.map((r) => r.url);
  assert.deepEqual(urls, [
    "/garden/i18n/zh-CN.json",
    "/garden/i18n/fr.json",
    "/garden/i18n/he.json",
  ]);
  for (const r of requests) {
    assert.equal(r.options.mode, "same-origin");
    assert.equal(r.options.credentials, "same-origin");
  }
});
