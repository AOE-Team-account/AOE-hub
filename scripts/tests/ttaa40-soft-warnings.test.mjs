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

const compiled = new Map();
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
    if (!compiled.has(full)) {
      compiled.set(full, ts.transpileModule(fs.readFileSync(full, "utf8"), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true }, fileName: full,
      }).outputText);
    }
    const js = compiled.get(full);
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

let active;
const sharedDb = { from: (table) => active.db.client.from(table), rpc: (...args) => active.db.client.rpc(...args) };
const sharedLoad = loader({
  "@/lib/supabase/service": { createServiceRoleClient: () => sharedDb },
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
      active.calls.push(messages);
      const input = JSON.parse(messages[1].content);
      const result = await active.answer(input, messages);
      return { text: typeof result === "string" ? result : JSON.stringify(result), provider: "mock" };
    },
  },
  "@/lib/server-secrets": { isCronRequest: (request) => request.headers.get("authorization") === "Bearer mock-cron" },
  "@/lib/i18n/strings": { STATIC_LANGUAGES: ["en", "zh-CN", "zh-TW"], isStaticLanguage: () => false },
  "./languages": { LANG_PATTERN: /.*/, englishNameOf: (c) => c },
});

function setup(answer, options = {}) {
  const db = database(options);
  const calls = [];
  active = { db, calls, answer };
  return { ...db, load: sharedLoad, calls, queue: sharedLoad("src/lib/translate/pretranslate.ts") };
}

function quiet(t) {
  const logs = [];
  t.mock.method(console, "warn", (...args) => logs.push(args.map(String).join(" ")));
  return logs;
}


const cases = JSON.parse(fs.readFileSync(path.join(root, "scripts/tests/fixtures/ttaa40-good-translations.json"), "utf8"));

function cut(text, fraction) {
  const chars = [...text];
  return chars.slice(0, Math.round(chars.length * fraction)).join("").trim();
}
const q = pure("src/lib/translate/quality.ts");

test("all 34 good translations from the ttaa40 report are saved by pretranslation", async (t) => {
  quiet(t);
  assert.equal(cases.length, 34);
  for (const c of cases) {
    const s = setup(() => ({ source: c.from, translations: { [c.to]: c.translation } }));
    const result = await s.queue.pretranslateItem(
      { type: "experience-post", id: "case-" + c.n, fields: [{ field: "body", text: c.source }] },
      { targetLangs: [c.to] },
    );
    assert.equal(result.failed, 0, "case " + c.n + ": " + c.kind);
    assert.equal(s.tables.content_translations.length, 1, "case " + c.n);
    assert.equal(s.tables.content_translations[0].translated, c.translation, "case " + c.n);
    assert.equal(s.calls.length, 1, "case " + c.n);
  }
});

test("15% cuts of the ttaa40 translations are rejected and 50% cuts are saved with warnings", async (t) => {
  quiet(t);
  for (const c of cases) {
    for (const fraction of [0.15, 0.5]) {
      const text = cut(c.translation, fraction);
      const s = setup(() => ({ source: c.from, translations: { [c.to]: text } }));
      const result = await s.queue.pretranslateItem(
        { type: "experience-post", id: "cut-" + c.n, fields: [{ field: "body", text: c.source }] },
        { targetLangs: [c.to] },
      );
      const label = "case " + c.n + " " + fraction;
      const verdict = q.judgeAiAnswer(c.source, { source: c.from, text }, c.to);
      if (fraction === 0.15) {
        assert.equal(verdict.kind, "fail", label);
        assert.equal(result.failed, 1, label);
        assert.equal(s.tables.content_translations.length, 0, label);
        assert.equal(result.warnings, undefined, label);
      } else {
        assert.equal(result.failed, 0, label);
        assert.equal(s.tables.content_translations[0]?.translated, text, label);
        assert.deepEqual(result.warnings, [{ id: "cut-" + c.n, lang: c.to, field: "body", reason: "possibly_incomplete" }], label);
        assert.equal(s.calls.length, 1, label);
      }
    }
  }
});

test("sentence counting ignores trailing punctuation, emoji and list items", () => {
  const original = q.translationStructure("We read a book. We go outside.");
  assert.equal(original.sentences, 2);
  for (const ending of [" !!.", " 🎉🎉", " 👨‍👩‍👧", " 🇨🇦", " 👍🏽", " 1️⃣", ".\n🎉", "!\n\n..."]) {
    assert.equal(q.translationStructure("We read a book. We go outside" + ending).sentences, 2, ending);
  }
  const list = q.translationStructure("Please bring:\n- a bottle\n1. a jacket\n• a notebook\n\n🎉");
  assert.equal(list.sentences, 1);
  assert.equal(list.lists, 3);
  assert.equal(q.translationStructure("The children had a wonderful day 🎉").ended, true);
  assert.equal(q.translationStructure("We read a book.🎉 We go outside.🎉").sentences, 2);
});

test("cron reports only saved incomplete translations and logs metadata without content", async (t) => {
  const logs = quiet(t);
  const c = cases.find((x) => x.n === 14);
  const half = cut(c.translation, 0.5);
  const id = "2ad90854-ea91-4c08-8648-d311615c684f";
  const post = { id, title: null, body: c.source };
  const s = setup(() => ({ source: c.from, translations: { en: half } }), { posts: [post] });
  const cron = s.load("src/app/api/cron/translate-queue/route.ts");
  const request = (auth) => new Request("http://localhost/api/cron/translate-queue?maxItems=1&maxUiChunks=0&paceMs=0&lang=en", {
    method: "POST", headers: auth ? { authorization: "Bearer mock-cron" } : {},
  });
  assert.equal((await cron.POST(request(false))).status, 401);
  const response = await cron.POST(request(true));
  const json = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(json.failures, []);
  assert.equal(json.failed, 0);
  assert.equal(json.translationsSaved, 1);
  const expected = { id, lang: "en", field: "body", reason: "possibly_incomplete" };
  assert.deepEqual(json.warnings, [expected]);
  assert.equal(s.calls.length, 1);
  assert.equal(s.tables.content_translations[0].translated, half);
  assert.deepEqual(Object.keys(s.tables.content_translations[0]).sort(),
    ["field", "item_id", "item_type", "method", "source_hash", "source_lang", "target_lang", "translated"]);
  assert.deepEqual(logs, ["Translation possibly incomplete: " + JSON.stringify(expected)]);
  for (const log of logs) {
    assert.equal(log.includes(c.source), false);
    assert.equal(log.includes(half), false);
  }
  assert.equal(JSON.stringify(json).includes(half), false);

  const failedDb = setup(() => ({ source: c.from, translations: { en: half } }), { posts: [post], dbError: true });
  const dbResult = await failedDb.queue.runTranslateQueueBatch({ onlyLang: "en", maxItems: 1, maxUiChunks: 0, paceMs: 0 });
  assert.deepEqual(dbResult.warnings, []);
  assert.equal(dbResult.failures[0].reason, "database");

  const complete = setup(() => ({ source: c.from, translations: { en: c.translation } }), { posts: [post] });
  const ok = await complete.queue.runTranslateQueueBatch({ onlyLang: "en", maxItems: 1, maxUiChunks: 0, paceMs: 0 });
  assert.deepEqual(ok.warnings, []);
});

test("on-demand translation saves and logs a warning without showing it to members", async (t) => {
  const logs = quiet(t);
  const c = cases.find((x) => x.n === 14);
  const half = cut(c.translation, 0.5);
  const id = "2ad90854-ea91-4c08-8648-d311615c684f";
  const s = setup(() => ({ items: [{ id: "1", source: c.from, translation: half }] }), { posts: [{ id, title: null, body: c.source }] });
  const content = s.load("src/lib/translate/content.ts");
  const request = [{ type: "experience-post", id, field: "body" }];
  const result = await content.translateItems(s.client, request, "en", "English");
  assert.deepEqual(result, { ["experience-post:" + id + ":body"]: { text: half, source: c.from, status: "translated" } });
  assert.equal(s.calls.length, 1);
  assert.equal(s.tables.content_translations[0].translated, half);
  assert.deepEqual(logs, ["Translation possibly incomplete: " + JSON.stringify({ id, lang: "en", field: "body", reason: "possibly_incomplete" })]);
  const cached = await content.translateItems(s.client, request, "en", "English");
  assert.deepEqual(cached, result);
});

test("hard failures remain rejected even when the output would also be incomplete", () => {
  const c = cases.find((x) => x.n === 14);
  const english = cases.find((x) => x.n === 8);
  const samples = [
    [english.source, "", "en", "de", "missing"],
    [english.source, english.source, "en", "de", "echo"],
    [english.source, c.source, "en", "he", "script"],
    [english.source, "我們早上八點開始上課今天的課程包括閱讀寫作和數學", "en", "ja", null],
    [english.source, "您早上八点开始上课", "en", "zh-TW", "zh-tw-pronoun"],
    ["Our family learns together at Alpha Omega Education every weekend.", "Unsere Familie lernt jedes Wochenende gemeinsam bei AlphaOmega Education.", "en", "de", "brand-spacing"],
  ];
  for (const [source, text, from, to, reason] of samples) {
    const verdict = q.judgeAiAnswer(source, { source: from, text }, to);
    assert.equal(verdict.kind, "fail", JSON.stringify({ text, to, verdict }));
    if (reason) assert.equal(verdict.reason, reason, JSON.stringify({ text, to, verdict }));
  }
});

test("15% cuts are rejected for every pair among the nine common languages", () => {
  const langs = ["zh-CN", "zh-TW", "ja", "ko", "en", "de", "fr", "he", "ar"];
  const sets = JSON.parse(fs.readFileSync(path.join(root, "scripts/tests/fixtures/ttaa40-language-matrix.json"), "utf8"));
  const combined = Object.fromEntries(langs.map((l) => [l, sets.map((set) => set[l]).join(" ")]));
  const repeated = Object.fromEntries(langs.map((l) => [l, Array(4).fill(sets[0][l]).join(" ")]));
  let pairs = 0;
  for (const from of langs) {
    for (const to of langs) {
      if (from === to) continue;
      pairs++;
      for (const [index, set] of [...sets, combined, repeated].entries()) {
        const source = set[from];
        const full = set[to];
        const label = from + " -> " + to + " sample " + (index + 1);
        const answer = (text) => ({ source: from, text });

        assert.deepEqual(q.judgeAiAnswer(source, answer(cut(full, 0.15)), to), { kind: "fail", reason: "too-short" }, label + " 15%");
        assert.deepEqual(q.judgeAiAnswer(source, answer(full), to), { kind: "translated" }, label + " full");
        assert.equal(q.translationCompletenessWarning(source, answer(full), to), null, label + " full warning");

        const half = cut(full, 0.5);
        assert.deepEqual(q.judgeAiAnswer(source, answer(half), to), { kind: "translated" }, label + " 50%");
        assert.equal(q.translationCompletenessWarning(source, answer(half), to), "possibly_incomplete", label + " 50% warning");
      }
    }
  }
  assert.equal(pairs, 72);
});

test("all 34 good translations from the ttaa40 report have no completeness warning", () => {
  for (const c of cases) {
    assert.equal(q.translationCompletenessWarning(c.source, { source: c.from, text: c.translation }, c.to), null, "case " + c.n);
  }
});
