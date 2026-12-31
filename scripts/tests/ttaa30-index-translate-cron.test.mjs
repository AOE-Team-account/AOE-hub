import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import crypto from "node:crypto";
import { createRequire } from "node:module";

const ts = createRequire(import.meta.url)("typescript");
const read = (p) => fs.readFileSync(new URL("../../" + p, import.meta.url), "utf8");

function load(path, deps, env = {}) {
  const js = ts.transpileModule(read(path), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2017 },
  }).outputText;
  const exports = {};
  const req = (name) => {
    if (name in deps) return deps[name];
    throw new Error("Unexpected import: " + name);
  };
  new Function("require", "exports", "process", js)(req, exports, { env });
  return exports;
}

const indexed = { documents: 5, pendingDocuments: 0, processedThisRun: 2, done: true };

function setup(translate, { indexFails = false, disabled = false } = {}) {
  const calls = [];
  const secrets = load("src/lib/server-secrets.ts",
    { "server-only": {}, "node:crypto": crypto },
    disabled ? {} : { CRON_SECRET: "local-test-cron-value" });
  const summary = { uiChunksRun: 1, uiStringsFilled: 2, itemsProcessed: 1, translationsSaved: 18, failed: 0, paused: false };
  const translator = {
    runTranslateQueueBatch: (opts) => {
      calls.push({ kind: "translate", opts });
      return translate ? translate(opts) : Promise.resolve(summary);
    },
  };
  const deps = {
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "@/lib/server-secrets": secrets,
    "@/lib/ai/server/indexer": {
      runIndexing: async (budget) => {
        calls.push({ kind: "index", budget });
        if (indexFails) throw new Error("index failed");
        return indexed;
      },
    },
    "@/lib/translate/pretranslate": translator,
    "@/lib/translate/pretranslate-config": { PRETRANSLATED_LANGUAGES: ["en", "fr"] },
  };
  const route = load("src/app/api/cron/index-knowledge/route.ts", deps);
  const dedicated = load("src/app/api/cron/translate-queue/route.ts", deps);
  const request = (authorization = "Bearer local-test-cron-value") =>
    new Request("http://localhost/api/cron/index-knowledge", {
      method: "POST",
      headers: authorization === null ? {} : { authorization },
    });
  return { route, dedicated, request, calls, summary };
}

const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

test("index-knowledge runs one default translation batch after indexing", async () => {
  const s = setup();
  const res = await s.route.POST(s.request());
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ...indexed, translation: { status: "ok", summary: s.summary } });
  assert.deepEqual(s.calls.map((c) => c.kind), ["index", "translate"]);
  assert.equal(s.calls[0].budget, 50_000);

  await s.dedicated.POST(s.request());
  const first = s.calls[1].opts;
  const second = s.calls[2].opts;
  assert.deepEqual([first.maxItems, first.maxUiChunks, first.paceMs], [second.maxItems, second.maxUiChunks, second.paceMs]);
  assert.equal(second.shouldStop, undefined);
});

test("indexing keeps its success response when translation throws or rejects", async (t) => {
  const logs = t.mock.method(console, "error", () => {});
  for (const translate of [
    () => { throw new Error("sync failure"); },
    () => Promise.reject(new Error("async failure")),
  ]) {
    const s = setup(translate);
    const res = await s.route.POST(s.request());
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ...indexed, translation: { status: "error" } });
  }
  assert.equal(logs.mock.callCount(), 2);
});

test("index-knowledge stops waiting for translation after 20 seconds", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  const logs = t.mock.method(console, "error", () => {});
  let rejectLate;
  const s = setup(() => new Promise((_resolve, reject) => { rejectLate = reject; }));
  let done = false;
  const pending = s.route.POST(s.request()).then((r) => { done = true; return r; });
  await flush();
  assert.equal(s.calls.filter((c) => c.kind === "translate").length, 1);
  t.mock.timers.tick(19_999);
  await flush();
  assert.equal(done, false);
  t.mock.timers.tick(1);
  const res = await pending;
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ...indexed, translation: { status: "timeout" } });
  assert.equal(s.calls[1].opts.shouldStop(), true);
  assert.equal(logs.mock.callCount(), 1);
  rejectLate(new Error("late failure"));
  await flush();
});

test("index-knowledge still requires the same cron authorization", async () => {
  for (const header of [null, "", "Bearer wrong", "local-test-cron-value"]) {
    const s = setup();
    const res = await s.route.POST(s.request(header));
    assert.equal(res.status, 401);
    assert.deepEqual(await res.json(), { error: "Unauthorized" });
    assert.deepEqual(s.calls, []);
  }
  const disabled = setup(undefined, { disabled: true });
  assert.equal((await disabled.route.POST(disabled.request())).status, 401);
  assert.deepEqual(disabled.calls, []);
});

test("an indexing failure keeps its original error response", async (t) => {
  t.mock.method(console, "error", () => {});
  const s = setup(undefined, { indexFails: true });
  const res = await s.route.POST(s.request());
  assert.equal(res.status, 500);
  assert.deepEqual(await res.json(), { error: "Indexing failed." });
  assert.deepEqual(s.calls.map((c) => c.kind), ["index"]);
});
