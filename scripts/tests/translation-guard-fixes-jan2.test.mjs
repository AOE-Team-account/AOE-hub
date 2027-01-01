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
const en = JSON.parse(fs.readFileSync(path.join(root, "src/lib/i18n/en.json"), "utf8"));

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
const quality = pure("src/lib/translate/quality.ts");
const config = pure("src/lib/translate/pretranslate-config.ts");
const ui = pure("src/lib/translate/ui-fill.ts");

const source = fs.readFileSync(new URL("./fixtures/guardfix-chinese-source.txt", import.meta.url), "utf8").trim();
const hebrew = (n) => "ילדים לומדים בבית ".repeat(Math.ceil(n / 10)).slice(0, n).trimEnd();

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

function setup(answer, options = {}) {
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
      hubChat: async (messages) => {
        calls.push(messages);
        const input = JSON.parse(messages[1].content);
        const result = await answer(input, messages);
        return { text: typeof result === "string" ? result : JSON.stringify(result), provider: "mock" };
      },
    },
    "@/lib/i18n/strings": { STATIC_LANGUAGES: ["en", "zh-CN", "zh-TW"], isStaticLanguage: () => false },
    "./languages": { LANG_PATTERN: /.*/, englishNameOf: (c) => c },
  });
  return { ...db, calls, queue: load("src/lib/translate/pretranslate.ts"), languages: load("src/lib/translate/ui-languages.ts") };
}

function quiet(t) {
  const logs = [];
  t.mock.method(console, "warn", (...args) => logs.push(args.map(String).join(" ")));
  return logs;
}

const item = (text = source) => ({ type: "experience-post", id: "a81c72db-39b3-4199-ab8c-ef4c2dd266c1", fields: [{ field: "body", text }] });
const answer = (lang, text, src = "zh-CN") => ({ source: src, translations: { [lang]: text } });

function seedUi(db, missing = {}) {
  for (const { code } of config.PRETRANSLATED_AI_LANGUAGES) {
    const absent = new Set(missing[code] ?? []);
    for (const key of ui.uiKeysForAi(en)) {
      if (!absent.has(key)) db.tables.ui_strings.push({ lang: code, key, value: "stored" });
    }
  }
}

test("Hebrew: a long translation of dense Chinese text is saved, runaway additions are rejected", async (t) => {
  quiet(t);
  assert.equal(Math.max(Math.round(source.length * 2.5) + 120, 200), 4103);
  const output = ("ילדים לומדים בבית ומשתפים את מה שלמדו היום. ".repeat(102)).trim();
  assert.ok(output.length > 4103);
  const s = setup(() => answer("he", output));
  const res = await s.queue.pretranslateItem(item(), { targetLangs: ["he"] });
  assert.equal(res.saved, 1);
  assert.equal(res.failed, 0);
  assert.equal(s.tables.content_translations[0].translated, output);

  const limit = quality.maxTranslatedContentLength(source, "he");
  assert.equal(limit, config.maxContentTranslatedLength(source, "he"));
  assert.equal(quality.judgeAiAnswer(source, { source: "zh-CN", text: hebrew(limit + 10) }, "he").reason, "length");
  assert.equal(quality.maxTranslatedContentLength("An English source sentence.", "he"), 200);
  assert.equal(quality.maxTranslatedContentLength(source, "zh-TW"), 4103);
});

test("Hebrew and Arabic: digits, punctuation, direction marks and source quotations are allowed", () => {
  const arabicExtras = ["١٢٣", "٠", "،", "؛", "؟", "٫", "٬", "\u061c", "\u200e", "\u200f", "\u2067", "\u2069"];
  for (const extra of arabicExtras) {
    assert.equal(quality.hasRtlScriptMix("Welcome to our home", "ברוכים הבאים " + extra, "he"), false, extra);
    assert.equal(quality.hasRtlScriptMix("Welcome to our home", "مرحبا بكم " + extra, "ar"), false, extra);
  }
  assert.equal(quality.hasRtlScriptMix("The word سلام means peace", "המילה سلام פירושה שלום", "he"), false);
  assert.equal(quality.hasRtlScriptMix("The word שלום means peace", "كلمة שלום تعني السلام", "ar"), false);
  assert.equal(quality.judgeAiAnswer("Welcome to our home", { source: "en", text: "ברוכים הבאים مرحبا" }, "he").reason, "rtl-script-mix");

  const v = ui.validateTranslations(en, ["footer.line"], {
    "footer.line": "\u200fAOEhub (Alpha Omega Education) · מופעל על ידי AOE Team\u200f",
  }, "he");
  assert.deepEqual(v.good, [{ key: "footer.line", value: "AOEhub (Alpha Omega Education) · מופעל על ידי AOE Team" }]);
  for (const hidden of ["\u202e", "\u200b", "\u2060"]) {
    const bad = ui.validateTranslations(en, ["footer.line"], { "footer.line": "AOEhub (Alpha Omega Education) · מופעל על ידי AOE Team" + hidden }, "he");
    assert.equal(bad.failures["footer.line"].guard, "invisible");
  }
});

test("queue returns and logs a separate reason for every failed content translation", async (t) => {
  const logs = quiet(t);
  const cases = [
    [() => answer("he", hebrew(quality.maxTranslatedContentLength(source, "he") + 10)), "length", /limit is/],
    [() => answer("he", "ברוכים הבאים مرحبا"), "rtl-script-mix", /Arabic/],
    [() => answer("he", source), "echo", /unchanged/],
    [() => ({ source: "zh-CN", translations: {} }), "missing", /no translation/],
    [() => "not json", "provider-response", /not usable/],
    [() => "Sorry, I cannot translate this content.", "provider-refusal", /refused/],
    [() => answer("he", "Sorry, I cannot translate this content."), "provider-refusal", /refused/],
    [() => { throw new Error("The AI service refused the request and returned an empty answer."); }, "provider-refusal", /refused/],
    [() => { throw Object.assign(new Error("Invalid provider request"), { status: 400 }); }, "provider-error", /HTTP 400/],
  ];
  for (const [reply, reason, detail] of cases) {
    const s = setup(reply, { posts: [{ id: item().id, body: source }] });
    const res = await s.queue.runTranslateQueueBatch({ onlyLang: "he", maxUiChunks: 0, maxItems: 1, paceMs: 0 });
    // paceMs 0 is fine for a single request.
    assert.equal(res.translationsSaved, 0, reason);
    assert.equal(res.failed, 1, reason);
    assert.equal(res.failures.length, 1, reason);
    assert.equal(res.failures[0].reason, reason);
    assert.equal(res.failures[0].itemId, item().id);
    assert.equal(res.failures[0].field, "body");
    assert.equal(res.failures[0].lang, "he");
    assert.match(res.failures[0].detail, detail);
    assert.equal(s.tables.content_translations.length, 0);
  }
  assert.ok(logs.some((l) => l.includes("Translation queue item failed") && l.includes("provider-refusal")));
  assert.ok(logs.every((l) => !l.includes(source.slice(0, 80))));

  const brand = setup(() => answer("he", "AlphaOmega שלום לכולם", "en"));
  const b = await brand.queue.pretranslateItem(item("Alpha Omega welcomes everyone"), { targetLangs: ["he"] });
  assert.equal(b.failures[0].reason, "brand-spacing");

  const db = setup(() => answer("he", "שלום לכולם"), { dbError: true });
  const d = await db.queue.pretranslateItem(item("欢迎大家来到这里"), { targetLangs: ["he"] });
  assert.equal(d.failures[0].reason, "database");

  const sanitized = quality.sanitizeTranslationError(new Error("Failed https://example.com/?key=secret Bearer abc gsk_abcdef"));
  assert.equal(sanitized.includes("secret"), false);
  assert.equal(sanitized.includes("gsk_abcdef"), false);
});

test("Hebrew footer: unchanged English is not saved, and a real Hebrew translation is saved", async (t) => {
  const logs = quiet(t);
  let reply = en["footer.line"];
  const s = setup(() => ({ "footer.line": reply }));
  seedUi(s, { he: ["footer.line"] });

  for (const bad of [en["footer.line"], "AOEhub (Alpha Omega Education) - run by AOE Team."]) {
    reply = bad;
    const res = await s.queue.runTranslateQueueBatch({ onlyLang: "he", maxItems: 0, paceMs: 0 });
    assert.equal(res.uiStringsFilled, 0);
    assert.equal(res.failures[0].key, "footer.line");
    assert.equal(res.failures[0].reason, "echo");
    assert.equal(s.tables.ui_strings.some((r) => r.lang === "he" && r.key === "footer.line"), false);
  }
  assert.ok(logs.some((l) => l.includes("footer.line") && l.includes("echo")));

  reply = "AOEhub (Alpha Omega Education) · מופעל על ידי AOE Team";
  const good = await s.queue.runTranslateQueueBatch({ onlyLang: "he", maxItems: 0, paceMs: 0 });
  assert.equal(good.uiStringsFilled, 1);
  assert.deepEqual(good.failures, []);
  assert.equal(s.tables.ui_strings.find((r) => r.lang === "he" && r.key === "footer.line").value, reply);
});

test("source echoes are rejected for non-English targets while names and genuine same-language text remain", () => {
  const samples = {
    es: "Hola, bienvenidos a casa",
    fr: "Bonjour, bienvenue à la maison",
    ja: "こんにちは、ようこそ",
    ar: "مرحبا بكم في البيت",
  };
  for (const [lang, translated] of Object.entries(samples)) {
    const dictionary = { hello: "Hello, welcome home" };
    const rejected = ui.validateTranslations(dictionary, ["hello"], { hello: dictionary.hello }, lang);
    assert.equal(rejected.failures.hello?.guard, "echo", lang + " " + JSON.stringify(rejected));
    assert.equal(ui.validateTranslations(dictionary, ["hello"], { hello: translated }, lang).good.length, 1, lang);
    assert.equal(quality.judgeAiAnswer("Welcome everyone to our home", { source: lang, text: "Welcome everyone to our home" }, lang).reason, "echo", lang);
  }
  assert.equal(ui.validateTranslations({ x: "AOEhub (Alpha Omega Education)" }, ["x"], { x: "AOEhub (Alpha Omega Education)" }, "he").good.length, 1);
  assert.equal(ui.validateTranslations({ x: "Facebook" }, ["x"], { x: "Facebook" }, "he").good.length, 1);
  assert.equal(ui.validateTranslations({ "aiKey.provider.gemini": "Google Gemini" }, ["aiKey.provider.gemini"], { "aiKey.provider.gemini": "Google Gemini" }, "he").good.length, 1);
  assert.equal(ui.validateTranslations({ x: "Hello there" }, ["x"], { x: "Hello there" }, "en").good.length, 1);
  assert.deepEqual(quality.judgeAiAnswer("שלום לכולם", { source: "he", text: "שלום לכולם" }, "he"), { kind: "same" });
  assert.deepEqual(quality.judgeAiAnswer(source, { source: "he", text: source }, "he"), { kind: "fail", reason: "echo" });

  // A refusal word at the beginning of an ordinary translation is still a translation.
  assert.deepEqual(quality.judgeAiAnswer("孩子们的安全很重要", { source: "zh-CN", text: "Safety is important for children." }, "en"), { kind: "translated" });
});

test("UI provider errors and refusals are reported per key", async (t) => {
  quiet(t);
  for (const [error, expected] of [
    ["The AI service refused the request and returned an empty answer.", "provider-refusal"],
    ["Invalid provider request", "provider-error"],
  ]) {
    const s = setup(() => { throw new Error(error); });
    seedUi(s, { ar: ["tabs.experience"] });
    const res = await s.queue.runTranslateQueueBatch({ onlyLang: "ar", maxItems: 0, paceMs: 0 });
    assert.equal(res.failures.length, 1);
    assert.equal(res.failures[0].key, "tabs.experience");
    assert.equal(res.failures[0].reason, expected);
  }
});

test("Japanese board name: Chinese output is rejected and Japanese prompts omit Chinese glossary examples", async (t) => {
  quiet(t);
  let reply = "AOE 經驗分享板";
  const s = setup(() => ({ "tabs.experience": reply }));
  seedUi(s, { ja: ["tabs.experience"] });
  const bad = await s.queue.runTranslateQueueBatch({ onlyLang: "ja", maxItems: 0, paceMs: 0 });
  assert.equal(bad.failures[0].reason, "japanese");
  assert.equal(s.tables.ui_strings.some((r) => r.lang === "ja" && r.key === "tabs.experience"), false);

  const prompt = s.calls[0][0].content;
  assert.equal(prompt.includes("始終教育經驗分享板"), false);
  assert.equal(prompt.includes("始终教育经验分享板"), false);
  assert.ok(prompt.includes("AOE 体験ボード"));

  reply = "AOE 体験ボード";
  const good = await s.queue.runTranslateQueueBatch({ onlyLang: "ja", maxItems: 0, paceMs: 0 });
  assert.equal(good.uiStringsFilled, 1);
  assert.equal(s.tables.ui_strings.find((r) => r.lang === "ja" && r.key === "tabs.experience").value, reply);

  for (const chinese of ["AOE 经验分享板", "始終教育經驗分享板", "保存图片", "我們一起學習"]) {
    assert.equal(quality.isChineseForJapanese("AOE experience board", chinese, "ja"), true, chinese);
  }
  for (const japanese of ["言語", "確認", "自動", "編集", "保存", "無料", "開始", "選択", "資料", "個人情報", "輸送", "評論", "私の名前", "日本語"]) {
    assert.equal(quality.isChineseForJapanese("A label", japanese, "ja"), false, japanese);
  }
  assert.equal(quality.isChineseForJapanese("Hello", "經驗分享", "zh-TW"), false);

  const content = setup(() => answer("ja", "我們一起學習", "en"));
  const c = await content.queue.pretranslateItem(item("We learn together"), { targetLangs: ["ja"] });
  assert.equal(c.failures[0].reason, "japanese");
  assert.equal(content.calls[0][0].content.includes("始終教育經驗分享板"), false);
  assert.ok(config.translationGlossaryFor(["zh-TW"]).includes("始終教育經驗分享板"));
  assert.equal(config.translationGlossaryFor(["zh-TW"]).includes("始终教育经验分享板"), false);
  assert.ok(config.translationGlossaryFor(["zh-CN"]).includes("始终教育经验分享板"));
});

test("Arabic board name is reached by rotating default runs and targeted Arabic runs", async (t) => {
  quiet(t);
  const earlier = ["ja", "ko", "fr", "es"];
  const missing = { ar: ["tabs.experience"] };
  for (const l of earlier) missing[l] = ["tabs.experience"];
  const translations = {
    ja: "AOE 体験ボード",
    ko: "AOE 경험 공유 게시판",
    fr: "Tableau d'expériences de AOE",
    es: "Tablero de experiencias de AOE",
    ar: "لوحة تجارب AOE",
  };
  let refuseEarlier = true;
  const make = () => setup((input, messages) => {
    const lang = config.PRETRANSLATED_AI_LANGUAGES.find((l) => messages[0].content.includes("into " + l.englishName + " (" + l.code + ")")).code;
    if (refuseEarlier && earlier.includes(lang)) throw new Error("The AI service refused the request.");
    return { "tabs.experience": translations[lang] };
  }, {});

  const s = make();
  seedUi(s, missing);
  const realNow = Date.now();
  let clock = Math.floor(realNow / 900000) * 900000;
  while (config.rotateUiLanguages(config.PRETRANSLATED_AI_LANGUAGES, 3, clock)[0].code !== "ja") clock += 900000;
  t.mock.method(Date, "now", () => clock);

  let reached = false;
  for (let i = 0; i < 16 && !reached; i++) {
    await s.queue.runTranslateQueueBatch({ maxItems: 0, maxUiChunks: 3, paceMs: 0 });
    reached = s.tables.ui_strings.some((r) => r.lang === "ar" && r.key === "tabs.experience");
    // Keep earlier languages pending to model a continuing backlog.
    s.tables.ui_string_tries = [];
    clock += 900000;
  }
  assert.equal(reached, true);

  refuseEarlier = false;
  const targeted = make();
  seedUi(targeted, missing);
  const res = await targeted.queue.runTranslateQueueBatch({ onlyLang: "ar", maxItems: 0, paceMs: 0 });
  assert.equal(res.uiStringsFilled, 1);
  assert.equal(targeted.calls.length, 1);
  assert.equal(targeted.tables.ui_strings.find((r) => r.lang === "ar" && r.key === "tabs.experience").value, translations.ar);
});

test("a resting interface language does not block later languages", async (t) => {
  quiet(t);
  const s = setup(() => ({ "tabs.experience": "لوحة تجارب AOE" }));
  seedUi(s, { ja: ["tabs.experience"], ar: ["tabs.experience"] });
  s.tables.ui_fill_rest.push({ lang: "ja", rest_until: new Date(Date.now() + 3600000).toISOString() });
  const res = await s.queue.runTranslateQueueBatch({ maxItems: 0, paceMs: 0 });
  assert.equal(res.paused, false);
  assert.equal(s.tables.ui_strings.some((r) => r.lang === "ar" && r.key === "tabs.experience"), true);
});

test("member-facing interface routes do not expose internal translation failure details", async () => {
  const internal = [{ key: "footer.line", reason: "provider-error", detail: "internal provider detail" }];
  const route = loader({
    "next/server": { NextResponse: { json: (body, init) => ({ body, status: init?.status ?? 200 }) } },
    "@/lib/supabase/server": { createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: "member" } } }) } }) },
    "@/lib/ai/server/rate-limit": { rateLimitedShared: async () => false },
    "@/lib/translate/add-rate-limit": { isAddLanguageRateLimited: async () => false },
    "@/lib/translate/client-ip": {},
    "@/lib/client-ip": { clientIp: () => "local", clientNetwork: () => "local" },
    "@/lib/origin-guard": { refuseCrossSite: () => null },
    "@/lib/i18n/strings": { isStaticLanguage: () => false },
    "./languages": {},
    "@/lib/translate/languages": { LANG_PATTERN: /^[a-z-]+$/ },
    "@/lib/translate/ui-languages": {
      fillMissing: async () => ({ ok: true, filled: 0, remaining: 0, failures: internal }),
      addLanguage: async () => ({ ok: false }),
      buildStep: async () => ({ ok: false, error: "Try again.", failures: internal }),
    },
  });
  const request = (body) => new Request("https://example.test/api", { method: "POST", body: JSON.stringify(body) });
  const fill = await route("src/app/api/i18n/fill/route.ts").POST(request({ lang: "he" }));
  assert.deepEqual(fill.body, { ok: true, filled: 0, remaining: 0 });
  const add = await route("src/app/api/i18n/add/route.ts").POST(request({ lang: "he" }));
  assert.deepEqual(add.body, { ok: false, error: "Try again." });
});

test("short shared Latin-script words remain valid without allowing English sentences", () => {
  for (const [lang, key, value] of [["fr", "a", "Contact"], ["de", "a", "Video"], ["nl", "a", "Audio"]]) {
    assert.equal(ui.validateTranslations({ [key]: value }, [key], { [key]: value }, lang).good.length, 1);
  }
  assert.equal(ui.validateTranslations({ a: "Contact" }, ["a"], { a: "Contact" }, "he").failures.a.guard, "echo");
  assert.equal(ui.validateTranslations({ a: "Contact us today" }, ["a"], { a: "Contact us today" }, "fr").failures.a.guard, "echo");
  assert.equal(ui.validateTranslations(en, ["footer.line"], { "footer.line": en["footer.line"] }, "fr").failures["footer.line"].guard, "echo");
});
