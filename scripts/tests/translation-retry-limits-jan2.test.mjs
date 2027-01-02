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
      if (id.startsWith("@/lib/ai/server/") && full.startsWith(path.join(root, "src/lib/translate"))) {
        const relative = "./" + id.slice("@/lib/ai/server/".length);
        if (Object.hasOwn(mocks, relative)) return mocks[relative];
      }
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
const sharedDb = { from(table) { active.db.tables[table] ??= []; return active.db.client.from(table); }, rpc(...args) { return active.db.client.rpc(...args); } };
const AIProviderError = pure("src/lib/ai/server/chat-providers.ts").AIProviderError;
const load = loader({
  "@/lib/supabase/service": { createServiceRoleClient: () => sharedDb },
  "./budget": {
    contentCap: async () => 100,
    takeBudget: async () => true,
    refundBudget: async () => {}, uiFillCap: async () => 100,
  },
  "./google-keys": { googleKeys: async () => active.providers.map((key, i) => ({ id: String(i + 1), key, label: key })) },
  "./key-pool": { poolKeys: async () => [], QWEN_BASES: {} },
  "./chat-providers": {
    AIProviderError,
    chatComplete: async (target, messages) => {
      active.calls.push({ provider: target.apiKey, system: messages[0].content });
      if (active.failAll || (active.failFirst && active.calls.length === 1)) throw new AIProviderError("Provider unavailable", 503);
      const good = active.successAt === active.calls.length;
      if (!good && active.invalidJson) return "not json";
      const text = good ? "שותלים שעועית עם המשפחה שלנו" : "שותלים שעועית مع המשפחה שלנו";
      const input = JSON.parse(messages[1].content);
      if (active.ui) return JSON.stringify(Object.fromEntries(Object.keys(input).map((key) => [key, text])));
      if (input.items) return JSON.stringify({ items: input.items.map((x) => ({ id: x.id, source: "en", translation: text })) });
      return JSON.stringify({ source: "en", translations: { he: text } });
    },
  },
});


function scenario(count, options = {}) {
  const id = "2ad90854-ea91-4c08-8648-d311615c684f";
  const post = { id, title: "Planting beans with our family", body: "This week our family planted beans and measured them every morning." };
  const db = database({ posts: [post] });
  active = { db, providers: Array.from({ length: count }, (_, i) => "provider-" + (i + 1)), calls: [], ...options };
  return { ...active, db, id };
}

function quiet(t) {
  t.mock.method(console, "warn", () => {});
  t.mock.method(console, "error", () => {});
}

test("on-demand translation tries each provider once and makes at most three calls", async (t) => {
  quiet(t);
  const content = load("src/lib/translate/content.ts");
  for (const invalidJson of [false, true]) {
    for (const count of [1, 2, 3, 5]) {
      const s = scenario(count, { invalidJson });
      const result = await content.translateItems(s.db.client, [{ type: "experience-post", id: s.id, field: "title" }], "he", "Hebrew");
      assert.deepEqual(s.calls.map((c) => c.provider), s.providers.slice(0, 3), "providers=" + count + ", invalidJson=" + invalidJson);
      assert.equal(s.db.tables.content_translations.length, 0);
      assert.equal(result["experience-post:" + s.id + ":title"].text, null);
    }
  }
  const s = scenario(3, { failFirst: true });
  await content.translateItems(s.db.client, [{ type: "experience-post", id: s.id, field: "body" }], "he", "Hebrew");
  assert.deepEqual(s.calls.map((c) => c.provider), s.providers);
});

test("on-demand translation still saves a corrected answer from another provider", async (t) => {
  quiet(t);
  const content = load("src/lib/translate/content.ts");
  const s = scenario(3, { successAt: 2 });
  const result = await content.translateItems(s.db.client, [{ type: "experience-post", id: s.id, field: "title" }], "he", "Hebrew");
  assert.equal(result["experience-post:" + s.id + ":title"].text, "שותלים שעועית עם המשפחה שלנו");
  assert.equal(s.calls.length, 2);
  assert.match(s.calls[1].system, /use only Hebrew script/);
});

test("pretranslation and cron obey the same provider and call limits", async (t) => {
  quiet(t);
  const queue = load("src/lib/translate/pretranslate.ts");
  for (const count of [1, 2, 4]) {
    const s = scenario(count);
    const result = await queue.pretranslateItem(
      { type: "experience-post", id: s.id, fields: [{ field: "title", text: "Planting beans with our family" }] },
      { targetLangs: ["he"] },
    );
    assert.deepEqual(s.calls.map((c) => c.provider), s.providers.slice(0, 2));
    assert.equal(result.saved, 0);
  }
  const s = scenario(5, { failFirst: true });
  await queue.runTranslateQueueBatch({ onlyLang: "he", maxItems: 1, maxUiChunks: 0, paceMs: 0 });
  // The post has two fields; each gets its own shared limit.
  assert.ok(s.calls.length <= 6, "calls: " + s.calls.length);
  assert.deepEqual(s.calls.map((c) => c.provider), [
    "provider-1", "provider-2", "provider-3",
    // The first provider is resting after its earlier failure.
    "provider-2", "provider-3",
  ]);
});

test("JSON parser handles fifty thousand trailing braces quickly", () => {
  const value = { source: "en", translations: { he: "שותלים שעועית עם המשפחה שלנו" } };
  const json = JSON.stringify(value);
  const start = performance.now();
  const unmatched = config.parseMultiLangResponse(json + "\n" + "{".repeat(50000), ["he"], { field: "title" });
  const nested = config.parseMultiLangResponse(json + "\n" + "{".repeat(50000) + "}".repeat(50000), ["he"], { field: "title" });
  const elapsed = performance.now() - start;
  assert.equal(unmatched.translations.get("he"), value.translations.he);
  assert.equal(nested, null);
  assert.ok(elapsed < 1500, "parser took " + elapsed + " ms");

  assert.equal(config.parseMultiLangResponse(json + "\nDone {ok}", ["he"]).translations.get("he"), value.translations.he);
  assert.equal(config.parseMultiLangResponse(json + "\n" + JSON.stringify({ he: "כותרת אחרת" }), ["he"]), null);
  // A malformed earlier fragment must not hide a later conflicting object.
  assert.equal(config.extractTranslationObject(json + ' { " ' + JSON.stringify({ he: "כותרת אחרת" })), null);
});

test("plain-text title helper safely rejects non-string input", () => {
  for (const input of [undefined, null, 0, 42, true, {}, [], Symbol("title")]) {
    assert.equal(config.plainTranslatedTitle(input, "he"), null);
  }
  assert.equal(config.plainTranslatedTitle("שותלים שעועית", undefined), null);
  assert.equal(config.plainTranslatedTitle("שותלים שעועית", "he"), "שותלים שעועית");
});

test("cron interface translation uses the same provider limit", async (t) => {
  quiet(t);
  const queue = load("src/lib/translate/pretranslate.ts");
  for (const options of [{}, { failFirst: true }]) {
    for (const count of [1, 2, 5]) {
      const s = scenario(count, { ui: true, ...options });
      await queue.runTranslateQueueBatch({ onlyLang: "he", maxItems: 0, maxUiChunks: 1, paceMs: 0 });
      const used = s.calls.map((c) => c.provider);
      assert.ok(used.length > 0);
      assert.ok(used.length <= 3, JSON.stringify(used));
      assert.equal(new Set(used).size, used.length, JSON.stringify(used));
      assert.equal(s.db.tables.ui_strings.length, 0);
      if (!options.failFirst) assert.deepEqual(used, s.providers.slice(0, 2));
    }
  }
});

test("on-demand translation still reports paused when every provider is down", async (t) => {
  quiet(t);
  const content = load("src/lib/translate/content.ts");
  const s = scenario(5, { failAll: true });
  const id = "3ad90854-ea91-4c08-8648-d311615c684f";
  s.db.tables.experience_posts[0].id = id;
  const result = await content.translateItems(s.db.client, [{ type: "experience-post", id, field: "title" }], "he", "Hebrew");
  assert.equal(result["experience-post:" + id + ":title"].status, "paused");
  assert.deepEqual(s.calls.map((c) => c.provider), s.providers.slice(0, 3));
});
