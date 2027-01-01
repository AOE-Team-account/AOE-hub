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


const title = "Planting beans with our family";
const body = "This week our family planted beans and measured them every morning.";
const translated = {
  he: { title: "שותלים שעועית עם המשפחה שלנו", body: "השבוע המשפחה שלנו שתלה שעועית ומדדה אותה בכל בוקר." },
  ja: { title: "家族で豆を植えました", body: "今週、家族で豆を植えて毎朝大きさを測りました。" },
};
const post = { type: "experience-post", id: "2ad90854-ea91-4c08-8648-d311615c684f", fields: [{ field: "body", text: body }, { field: "title", text: title }] };
function replyFor(input, messages, source = "en") {
  const field = input.text === title ? "title" : "body";
  const spec = messages[0].content.split("\n").find((l) => l.startsWith("Target language codes:"));
  const languages = spec.replace("Target language codes:", "").trim().split(/,\s*/).map((x) => x.split(" ")[0]);
  return { source, translations: Object.fromEntries(languages.map((l) => [l, translated[l][field]])) };
}

test("pretranslation saves titles and bodies for every requested language", async (t) => {
  quiet(t);
  const s = setup((input, messages) => replyFor(input, messages));
  const res = await s.queue.pretranslateItem(post, { targetLangs: ["en", "he", "ja"] });
  assert.equal(res.failed, 0);
  for (const field of ["title", "body"]) {
    assert.deepEqual(s.tables.content_translations.filter((r) => r.field === field).map((r) => r.target_lang).sort(), ["en", "he", "ja"]);
  }
  assert.equal(JSON.parse(s.calls[0][1].content).text, title);
});

test("a failed title translation is retried and saved without waiting for a reader", async (t) => {
  quiet(t);
  let titleCalls = 0;
  const s = setup((input, messages) => {
    if (input.text === title && ++titleCalls === 1) return { source: "en", translations: {} };
    return replyFor(input, messages);
  });
  const res = await s.queue.pretranslateItem(post, { targetLangs: ["he", "ja"] });
  assert.equal(titleCalls, 2);
  assert.equal(res.failed, 0);
  assert.equal(res.saved, 4);
});

test("queue translates a missing title even when other fields have extra rows", async (t) => {
  quiet(t);
  const s = setup((input, messages) => replyFor(input, messages), { posts: [{ id: post.id, title, body }] });
  await s.queue.pretranslateItem({ ...post, fields: [{ field: "body", text: body }] }, { targetLangs: ["he", "ja"] });
  // Stray rows used to make the total count look complete and skip the title.
  s.tables.content_translations.push(
    { item_type: post.type, item_id: post.id, field: "custom_kind", target_lang: "he", source_hash: "old" },
    { item_type: post.type, item_id: post.id, field: "custom_kind", target_lang: "ja", source_hash: "old" },
  );
  for (const lang of ["he", "ja"]) {
    const res = await s.queue.runTranslateQueueBatch({ onlyLang: lang, maxUiChunks: 0, maxItems: 1, paceMs: 0 });
    assert.equal(res.translationsSaved, 1);
  }
  assert.equal(s.tables.content_translations.filter((r) => r.field === "title").length, 2);
  const done = await s.queue.runTranslateQueueBatch({ onlyLang: "he", maxUiChunks: 0, maxItems: 1, paceMs: 0 });
  assert.equal(done.itemsProcessed, 0);
});

test("titles and bodies report the same guard and provider failure reasons", async (t) => {
  quiet(t);
  for (const [make, reason] of [
    [() => ({ source: "en", translations: { he: "שלום مرحبا" } }), "rtl-script-mix"],
    [(input) => ({ source: "en", translations: { he: input.text } }), "echo"],
    [() => "Sorry, I cannot translate this content.", "provider-refusal"],
    [() => ({ source: "en", translations: {} }), "missing"],
  ]) {
    const s = setup(make, { posts: [{ id: post.id, title, body }] });
    const res = await s.queue.runTranslateQueueBatch({ onlyLang: "he", maxUiChunks: 0, maxItems: 1, paceMs: 0 });
    assert.equal(res.translationsSaved, 0);
    assert.deepEqual(res.failures.map((f) => [f.field, f.reason]), [["title", reason], ["body", reason]]);
  }
});
