import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

// All database and AI calls below are stand-ins.
const require = createRequire(import.meta.url);
const ts = require("typescript");
const root = fileURLToPath(new URL("../../", import.meta.url));

function loader(mocks = {}) {
  const cache = new Map();
  function resolve(base) {
    for (const c of [base, base + ".ts", base + ".tsx", base + ".json"]) {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
    }
    throw new Error("Cannot resolve " + base);
  }
  function load(rel) {
    const full = path.join(root, rel);
    if (cache.has(full)) return cache.get(full);
    if (full.endsWith(".json")) return JSON.parse(fs.readFileSync(full, "utf8"));
    const js = ts.transpileModule(fs.readFileSync(full, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
    }).outputText;
    const mod = { exports: {} };
    cache.set(full, mod.exports);
    new Function("require", "module", "exports", js)((id) => {
      if (Object.hasOwn(mocks, id)) return mocks[id];
      if (id === "server-only") return {};
      if (id.startsWith("@/")) return load(path.relative(root, resolve(path.join(root, "src", id.slice(2)))));
      if (id.startsWith("./") || id.startsWith("../")) return load(path.relative(root, resolve(path.resolve(path.dirname(full), id))));
      return require(id);
    }, mod, mod.exports);
    return mod.exports;
  }
  return load;
}

const pure = loader();
const config = pure("src/lib/translate/pretranslate-config.ts");


function database(options = {}) {
  const tables = {
    content_translations: [],
    ui_strings: [],
    ui_string_tries: [],
    ui_fill_rest: [],
    ui_languages: config.PRETRANSLATED_AI_LANGUAGES.map((l) => ({ code: l.code, english_name: l.englishName, status: "ready", done_keys: 10, total_keys: 10 })),
    experience_posts: options.posts ?? [],
    file_posts: [],
  };
  const client = {
    from(table) {
      let filters = [];
      let range = null;
      let limit = Infinity;
      let op = "select";
      let payload;
      let single = false;
      const q = {
        select() { return q; },
        eq(k, v) { filters.push((r) => r[k] === v); return q; },
        in(k, v) { filters.push((r) => v.includes(r[k])); return q; },
        is(k, v) { filters.push((r) => (r[k] ?? null) === v); return q; },
        order() { return q; },
        limit(n) { limit = n; return q; },
        range(a, b) { range = [a, b]; return q; },
        maybeSingle() { single = true; return q; },
        upsert(rows) { op = "upsert"; payload = rows; return q; },
        insert(rows) { op = "upsert"; payload = rows; return q; },
        update(rows) { op = "update"; payload = rows; return q; },
        delete() { op = "delete"; return q; },
        then(resolve, reject) {
          try {
            let rows = tables[table].filter((r) => filters.every((f) => f(r)));
            if (op === "upsert") {
              if (options.dbError) return Promise.resolve({ data: null, error: { message: "database write failed" } }).then(resolve, reject);
              tables[table].push(...(Array.isArray(payload) ? payload : [payload]));
            } else if (op === "update") {
              for (const r of rows) Object.assign(r, payload);
            } else if (op === "delete") {
              tables[table] = tables[table].filter((r) => !rows.includes(r));
            }
            const count = rows.length;
            if (range) rows = rows.slice(range[0], range[1] + 1);
            rows = rows.slice(0, limit);
            return Promise.resolve({ data: single ? (rows[0] ?? null) : rows, error: null, count }).then(resolve, reject);
          } catch (e) {
            return Promise.reject(e).then(resolve, reject);
          }
        },
      };
      return q;
    },
    async rpc(name, args) {
      if (name === "bump_ui_string_tries") {
        for (const key of args.p_keys) tables.ui_string_tries.push({ lang: args.p_lang, key, tries: 1 });
      }
      return { data: null, error: null };
    },
  };
  return { tables, client };
}

function quiet(t) {
  const logs = [];
  t.mock.method(console, "warn", (...args) => logs.push(args.map(String).join(" ")));
  return logs;
}


function scenario(answers, options = {}) {
  const db = database(options);
  const calls = [];
  const load = loader({
    "@/lib/supabase/service": { createServiceRoleClient: () => db.client },
    "./budget": {
      contentCap: async () => 100,
      uiFillCap: async () => 100,
      maxAiLanguages: async () => 100,
      newLanguageCap: async () => 100,
      takeBudget: async () => true,
      refundBudget: async () => {},
    },
    "@/lib/ai/server/hub-ai": {
      hubChat: async (messages, opts) => {
        calls.push({ system: messages[0].content, input: JSON.parse(messages[1].content), skip: opts.skipProviders ?? [] });
        const value = typeof answers === "function" ? answers(calls.length - 1, calls.at(-1)) : answers[Math.min(calls.length - 1, answers.length - 1)];
        assert.notEqual(value, undefined, "unexpected AI call");
        return {
          text: typeof value === "string" ? value : JSON.stringify(value),
          provider: calls.length === 1 ? "gemini" : "groq",
        };
      },
    },
    "@/lib/i18n/strings": { STATIC_LANGUAGES: ["en", "zh-CN", "zh-TW"], isStaticLanguage: () => false },
    "./languages": { LANG_PATTERN: /.*/, englishNameOf: (c) => c },
  });
  return { ...db, calls, queue: load("src/lib/translate/pretranslate.ts"), languages: load("src/lib/translate/ui-languages.ts") };
}

const quality = pure("src/lib/translate/quality.ts");
const ui = pure("src/lib/translate/ui-fill.ts");
const en = pure("src/lib/i18n/en.json");
const sourceTitle = "US — Federal school choice tax credit funds homeschooling costs";
const hebrewTitle = "ארה״ב — זיכוי מס פדרלי לבחירת בית ספר מממן הוצאות חינוך ביתי";
const item = (field = "title") => ({ type: "experience-post", id: "34c225d1-8d07-4b66-b3c6-e5779683a51f", fields: [{ field, text: sourceTitle }] });
const multi = (value, lang = "he") => JSON.stringify({ source: "en", translations: { [lang]: value } });
const fence = String.fromCharCode(96).repeat(3);

function missingOnly(keys, lang) {
  return Object.keys(en).filter((k) => ui.uiKeysForAi(en).includes(k) && !keys.includes(k)).map((key) => ({ lang, key, value: "stored" }));
}
function uiScenario(keys, lang, answers) {
  const s = scenario(answers);
  s.tables.ui_strings.push(...missingOnly(keys, lang));
  return s;
}

test("Hebrew guard ignores punctuation and directional marks but rejects actual Arabic letters", () => {
  const source = en["thankyou.guest.text"];
  for (const out of [
    "התחברו ונראה לכם את דף התודה.",
    "\u200fהתחברו، ונראה לכם את דף התודה؟",
    "\u061cהתחברו ٠١٢٣ ונראה לכם את דף התודה.",
    "התחברו ונראה לכם את דף התודה שָׁלוֹם.",
  ]) assert.equal(quality.hasRtlScriptMix(source, out, "he"), false, out);
  for (const [lang, out] of [["he", "התחברו ونראה לכם"], ["ar", "سجل الدخول שעכשיו"]]) {
    assert.equal(quality.hasRtlScriptMix(source, out, lang), true);
  }
  const result = ui.validateTranslations(en, ["thankyou.guest.text"], { "thankyou.guest.text": "התחברו وנראה לכם את דף התודה." }, "he");
  assert.deepEqual(result.bad, ["thankyou.guest.text"]);
  assert.match(result.failures["thankyou.guest.text"].detail, /U\+0648/);
});

test("mixed Hebrew and Arabic interface output retries only failed keys with a script hint", async (t) => {
  quiet(t);
  const keys = ["forgot.help", "thankyou.guest.text"];
  const forgot = "הזינו את כתובת הדוא״ל שבה נרשמתם. אם יש לה חשבון, נשלח קישור שפועל פעם אחת ופג תוקפו לאחר זמן קצר.";
  const thanks = "התחברו ונראה לכם את דף התודה שלכם.";
  const s = uiScenario(keys, "he", [
    { "forgot.help": forgot, "thankyou.guest.text": "התחברו وנראה לכם את דף התודה." },
    { "thankyou.guest.text": thanks },
  ]);
  const result = await s.languages.fillMissing("he");
  assert.equal(result.ok, true);
  assert.equal(result.filled, 2);
  assert.equal(s.calls.length, 2);
  assert.deepEqual(Object.keys(s.calls[1].input), ["thankyou.guest.text"]);
  assert.match(s.calls[1].system, /use only Hebrew script/);
  assert.deepEqual(s.calls[1].skip, ["gemini"]);
  assert.equal(s.tables.ui_strings.find((r) => r.key === "thankyou.guest.text").value, thanks);

  const bad = uiScenario(["thankyou.guest.text"], "he", [
    { "thankyou.guest.text": "התחברו وנראה לכם את דף התודה." },
  ]);
  const failed = await bad.languages.fillMissing("he");
  assert.equal(failed.filled, 0);
  assert.equal(bad.tables.ui_strings.some((r) => r.key === "thankyou.guest.text"), false);
});

test("content with mixed scripts retries with the matching script instruction", async (t) => {
  quiet(t);
  const s = scenario([multi("ארה״ב — زيكوي מס فدرالي"), multi(hebrewTitle)]);
  const res = await s.queue.pretranslateItem(item(), { targetLangs: ["he"] });
  assert.equal(res.saved, 1);
  assert.equal(res.failed, 0);
  assert.match(s.calls[1].system, /use only Hebrew script/);
  assert.deepEqual(s.calls[1].skip, ["gemini"]);
  const ar = scenario([multi("الولايات المتحدة — זיכוי מס", "ar"), multi("الولايات المتحدة — ائتمان ضريبي فدرالي لاختيار المدرسة يمول تكاليف التعليم المنزلي", "ar")]);
  const result = await ar.queue.pretranslateItem(item(), { targetLangs: ["ar"] });
  assert.equal(result.saved, 1);
  assert.match(ar.calls[1].system, /use only Arabic script/);
});

test("Japanese brand credits and AI markers are accepted while untranslated sentences are rejected", () => {
  for (const [key, outputs] of Object.entries({
    "lang.aiMark": ["(AI)", "（AI）", "(IA)", "AI"],
    "footer.geoCredit": ["IP Geolocation by DB-IP", "IP Geolocation by DB-IP.", "DB-IP による IP 地理位置情報"],
    "footer.weatherCredit": ["Weather data by Open-Meteo.com", "Weather data by Open-Meteo.com。", "Open-Meteo.com による天気データ"],
  })) {
    for (const value of outputs) {
      const r = ui.validateTranslations(en, [key], { [key]: value }, "ja");
      assert.deepEqual(r.bad, [], key + ": " + value);
      assert.equal(quality.isUiSourceFallback(en[key], value, "ja"), false, key + ": " + value);
    }
  }
  for (const [source, output] of [
    [en["thankyou.guest.text"], en["thankyou.guest.text"]],
    ["Sign in to AOEhub to continue.", "Sign in to AOEhub to continue."],
    ["Weather data by Open-Meteo.com", "Weather data by DB-IP"],
    ["IP Geolocation by DB-IP", "IP Geolocation by DB-IP and more text"],
    ["(AI)", "Please sign in"],
    ["Save changes", "Save changes!"],
  ]) {
    const r = ui.validateTranslations({ label: source }, ["label"], { label: output }, "ja");
    assert.deepEqual(r.bad, ["label"], source + " -> " + output);
    assert.equal(quality.isUiSourceFallback(source, output, "ja"), true, source + " -> " + output);
  }
  for (const term of ["DB-IP", "Open-Meteo.com", "IP Geolocation by DB-IP", "Weather data by Open-Meteo.com"]) {
    assert.ok(config.TRANSLATION_GLOSSARY_RULES.includes(term));
  }
});

test("parser accepts fenced JSON, trailing commentary, and a single plain-text title", async (t) => {
  quiet(t);
  const valid = multi(hebrewTitle);
  for (const raw of [
    valid,
    fence + "json\n" + valid + "\n" + fence,
    valid + "\nThis is the Hebrew translation. {done}",
    hebrewTitle,
    fence + "\n" + hebrewTitle + "\n" + fence,
    JSON.stringify({ title: hebrewTitle }),
  ]) {
    const s = scenario([raw]);
    const res = await s.queue.pretranslateItem(item(), { targetLangs: ["he"] });
    assert.equal(res.saved, 1, raw);
    assert.equal(s.tables.content_translations[0].translated, hebrewTitle);
    assert.equal(s.calls.length, 1);
  }
  assert.equal(config.parseMultiLangResponse(hebrewTitle, ["he", "ar"], { field: "title" }), null);
  assert.equal(config.parseMultiLangResponse(hebrewTitle, ["he"], { field: "body" }), null);
});

test("invalid title responses retry with a stricter prompt and never save garbage", async (t) => {
  quiet(t);
  const garbage = [
    "",
    "??? 123",
    "null",
    "Error: service unavailable",
    '{"source":"en","translations":{"he":"' + hebrewTitle,
    '<html>' + hebrewTitle + '</html>',
    JSON.stringify([{ source: "en", translations: { he: hebrewTitle } }]),
    JSON.stringify({ refusal: "cannot translate", translations: { he: hebrewTitle } }),
    multi(hebrewTitle) + "\n" + multi("כותרת אחרת לגמרי שמופיעה כאן"),
    sourceTitle,
    hebrewTitle + "\n" + hebrewTitle,
  ];
  for (const raw of garbage) {
    const s = scenario([raw, raw]);
    const res = await s.queue.pretranslateItem(item(), { targetLangs: ["he"] });
    assert.equal(res.saved, 0, raw);
    assert.equal(s.tables.content_translations.length, 0, raw);
    if (raw !== JSON.stringify({ refusal: "cannot translate", translations: { he: hebrewTitle } })) {
      assert.equal(s.calls.length, 2, raw);
      assert.match(s.calls[1].system, /Return exactly one valid JSON object/);
      assert.deepEqual(s.calls[1].skip, ["gemini"]);
    }
  }
  const recovered = scenario(["???", multi(hebrewTitle)]);
  const res = await recovered.queue.pretranslateItem(item(), { targetLangs: ["he"] });
  assert.equal(res.saved, 1);
});

test("interface translation retries unusable JSON", async (t) => {
  quiet(t);
  const s = uiScenario(["lang.aiMark"], "ja", ["not json", { "lang.aiMark": "(AI)" }]);
  const res = await s.languages.fillMissing("ja");
  assert.equal(res.filled, 1);
  assert.equal(s.calls.length, 2);
  assert.match(s.calls[1].system, /Return exactly one valid JSON object/);
  assert.deepEqual(s.calls[1].skip, ["gemini"]);
});

test("backfill prints possibly incomplete warnings for each run and the total", async () => {
  const { runBackfillLoop, parseArgs } = await import("../backfill-translations.mjs");
  const logs = [];
  const responses = [
    { uiChunksRun: 1, itemsProcessed: 1, warnings: [
      { id: "post-1", lang: "he", field: "title", reason: "possibly_incomplete" },
      { id: "post-1", lang: "ja", field: "body", reason: "possibly_incomplete" },
    ] },
    { uiChunksRun: 0, itemsProcessed: 1, warnings: [
      { id: "post-2", lang: "ar", field: "body", reason: "possibly_incomplete" },
    ] },
    { uiChunksRun: 0, itemsProcessed: 0 },
  ];
  const summary = await runBackfillLoop(parseArgs(["--pace-ms=0"]), {
    siteUrl: "http://localhost",
    cronSecret: "test",
    sleep: async () => {},
    log: (line) => logs.push(line),
    fetch: async () => new Response(JSON.stringify(responses.shift()), { status: 200 }),
  });
  const details = logs.filter((l) => l.startsWith("Warning: ")).map((l) => JSON.parse(l.slice(9)));
  assert.deepEqual(details, [
    { id: "post-1", lang: "he", field: "title", reason: "possibly_incomplete" },
    { id: "post-1", lang: "ja", field: "body", reason: "possibly_incomplete" },
    { id: "post-2", lang: "ar", field: "body", reason: "possibly_incomplete" },
  ]);
  assert.ok(logs.includes("Run 1 possibly_incomplete=2"));
  assert.ok(logs.includes("Run 2 possibly_incomplete=1"));
  assert.ok(logs.includes("Run 3 possibly_incomplete=0"));
  assert.ok(logs.includes("Possibly incomplete warnings: 3"));
  assert.equal(summary.totalPossiblyIncomplete, 3);
});
