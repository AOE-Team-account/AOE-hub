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


const title = "A welcome for you";
const body = "We hope you enjoy reading together with your family.";
const post = { type: "experience-post", id: "2ad90854-ea91-4c08-8648-d311615c684f", fields: [{ field: "title", text: title }, { field: "body", text: body }] };

test("zh-TW content prompts ask for friendly 你, and formal output is retried", async (t) => {
  quiet(t);
  const counts = new Map();
  const s = setup((input) => {
    const n = (counts.get(input.text) ?? 0) + 1;
    counts.set(input.text, n);
    const pronoun = n === 1 ? "您" : "你";
    return { source: "en", translations: { "zh-TW": input.text === title ? "歡迎" + pronoun + "加入這裡" : "希望" + pronoun + "喜歡和家人一起閱讀。" } };
  });
  const res = await s.queue.pretranslateItem(post, { targetLangs: ["zh-TW"] });
  assert.equal(res.failed, 0);
  assert.equal(res.saved, 2);
  assert.equal(s.calls.length, 4);
  for (const call of s.calls) assert.ok(call[0].content.includes('Never use "您"'));
  for (const row of s.tables.content_translations) {
    assert.equal(row.translated.includes("您"), false);
    assert.equal(row.translated.includes("你"), true);
  }
});

test("zh-TW title and body translations are not saved when repeated answers use 您", async (t) => {
  quiet(t);
  const s = setup(() => answer("zh-TW", "歡迎您和家人一起閱讀", "en"));
  const res = await s.queue.pretranslateItem(post, { targetLangs: ["zh-TW"] });
  assert.equal(s.tables.content_translations.length, 0);
  assert.deepEqual(res.failures.map((f) => [f.field, f.reason]), [["title", "zh-tw-pronoun"], ["body", "zh-tw-pronoun"]]);
});

test("zh-TW UI prompt includes the friendly 你 rule and formal UI output is rejected", async (t) => {
  quiet(t);
  let reply = "歡迎您再次回來";
  const s = setup(() => ({ "tabs.experience": reply }));
  s.tables.ui_languages.push({ code: "zh-TW", english_name: "Traditional Chinese", status: "ready", done_keys: 10, total_keys: 10 });
  for (const key of Object.keys(en)) {
    if (key !== "tabs.experience") s.tables.ui_strings.push({ lang: "zh-TW", key, value: "stored" });
  }
  const bad = await s.languages.fillMissing("zh-TW");
  assert.equal(bad.failures[0].guard ?? bad.failures[0].reason, "zh-tw-pronoun");
  assert.equal(s.tables.ui_strings.some((r) => r.lang === "zh-TW" && r.key === "tabs.experience"), false);
  assert.ok(s.calls[0][0].content.includes('Never use "您"'));

  reply = "歡迎你再次回來";
  await s.languages.fillMissing("zh-TW");
  assert.equal(s.tables.ui_strings.find((r) => r.lang === "zh-TW" && r.key === "tabs.experience")?.value, reply);
});

test("the zh-TW pronoun rule does not change Simplified Chinese or other languages", () => {
  for (const lang of ["zh-CN", "ja", "en"]) {
    assert.equal(config.translationGlossaryFor([lang]).includes('Never use "您"'), false);
  }
  assert.equal(quality.judgeAiAnswer("Welcome to you and your family", { source: "en", text: "欢迎您和家人来到这里" }, "zh-CN").kind, "translated");
  assert.deepEqual(quality.judgeAiAnswer("Welcome to you and your family", { source: "en", text: "歡迎您和家人來到這裡" }, "zh-TW"), { kind: "fail", reason: "zh-tw-pronoun" });
  const cn = ui.validateTranslations({ hello: "Welcome back" }, ["hello"], { hello: "欢迎您回来" }, "zh-CN");
  assert.equal(cn.good.length, 1);
  assert.equal(quality.judgeAiAnswer("歡迎您回來", { source: "zh-TW", text: "歡迎您回來" }, "zh-TW").kind, "same");
  assert.ok(config.TRANSLATION_GLOSSARY_RULES.includes('Never use "您"'));
});
