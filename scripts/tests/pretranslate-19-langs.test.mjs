import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

test("PRETRANSLATED_LANGUAGES has all 19 approved languages and glossary rules", async () => {
  const cfg = await import(path.join(root, "src/lib/translate/pretranslate-config.ts"));
  const expected = [
    "en", "zh-CN", "zh-TW", "ja", "ko", "fr", "es", "nl", "pt", "de",
    "it", "fi", "nb", "sv", "da", "pl", "el", "ar", "he",
  ];
  assert.deepEqual([...cfg.PRETRANSLATED_LANGUAGES], expected);
  assert.equal(cfg.PRETRANSLATED_LANGUAGES.length, 19);
  assert.equal(cfg.PRETRANSLATED_AI_LANGUAGES.length, 16);

  for (const term of ["AOE Hub", "始终教育", "始終教育", "始终教育经验分享板", "始終教育經驗分享板", "书集", "書集", "Taiwan"]) {
    assert.ok(cfg.TRANSLATION_GLOSSARY_RULES.includes(term), `Glossary must include ${term}`);
  }

  assert.ok(read("src/lib/translate/content.ts").includes("TRANSLATION_GLOSSARY_RULES"));
  assert.ok(read("src/lib/translate/ui-languages.ts").includes("translationGlossaryFor([code])"));
  assert.ok(read("src/lib/translate/pretranslate.ts").includes("translationGlossaryFor(targetLangs)"));
});

test("parseMultiLangResponse and splitLangBatches batch all languages into one call for normal posts", async () => {
  const cfg = await import(path.join(root, "src/lib/translate/pretranslate-config.ts"));
  const langs = cfg.PRETRANSLATED_AI_LANGUAGES.map((l) => l.code);

  // Normal post: 1 batched call for all 16 languages
  assert.equal(cfg.splitLangBatches(langs, 500).length, 1);
  // Long post: splits safely into smaller batches
  assert.ok(cfg.splitLangBatches(langs, 4000).length >= 4);

  const raw = 'Here is JSON: {"source":"en","translations":{"ja":"こんにちは","fr":"Bonjour","unknown":"ignore","ko":"   ","ar":"مرحبا"}}';
  const parsed = cfg.parseMultiLangResponse(raw, ["ja", "fr", "ko", "ar"], "Hello");
  assert.ok(parsed);
  assert.equal(parsed.source, "en");
  assert.equal(parsed.translations.get("ja"), "こんにちは");
  assert.equal(parsed.translations.get("fr"), "Bonjour");
  assert.equal(parsed.translations.get("ar"), "مرحبا");
  assert.equal(parsed.translations.has("unknown"), false);
  assert.equal(parsed.translations.has("ko"), false);

  assert.equal(cfg.parseMultiLangResponse("not json", ["ja"], "Hello"), null);
});

test("retryWithBackoff retries transient 429/5xx errors with exponential backoff and stops on 400", async () => {
  const cfg = await import(path.join(root, "src/lib/translate/pretranslate-config.ts"));
  const delays = [];
  let calls = 0;

  const result = await cfg.retryWithBackoff(
    async () => {
      calls++;
      if (calls < 3) {
        const err = new Error("Too many requests");
        err.status = 429;
        throw err;
      }
      return "ok";
    },
    { maxRetries: 3, baseDelayMs: 100, sleep: async (ms) => { delays.push(ms); } },
  );
  assert.equal(result, "ok");
  assert.equal(calls, 3);
  assert.deepEqual(delays, [100, 200]);

  let badCalls = 0;
  await assert.rejects(
    () =>
      cfg.retryWithBackoff(
        async () => {
          badCalls++;
          const err = new Error("Bad request");
          err.status = 400;
          throw err;
        },
        { maxRetries: 3, baseDelayMs: 100, sleep: async () => {} },
      ),
    /Bad request/,
  );
  assert.equal(badCalls, 1);
});

test("publish routes trigger pre-translation via after() and 15-min cron safety net is wired", () => {
  for (const rel of [
    "src/app/api/experience/post/route.ts",
    "src/app/api/buzzora/post/route.ts",
    "src/app/api/upload/init/route.ts",
    "src/app/api/upload/complete/route.ts",
  ]) {
    const src = read(rel);
    assert.ok(src.includes("after("), `${rel} must use after()`);
    assert.ok(src.includes("pretranslateItem("), `${rel} must call pretranslateItem()`);
  }

  const buzzCron = read("src/app/api/cron/buzzora/route.ts");
  assert.ok(buzzCron.includes("after(") && buzzCron.includes("runTranslateQueueBatch("));

  const queueRoute = read("src/app/api/cron/translate-queue/route.ts");
  assert.ok(queueRoute.includes("isCronRequest(request)"), "translate-queue must require CRON_SECRET");
  assert.ok(queueRoute.includes("runTranslateQueueBatch("));

  const wf = read(".github/workflows/scheduled-jobs.yml");
  assert.ok(wf.includes("/api/cron/translate-queue"), "scheduled-jobs.yml must call /api/cron/translate-queue");
});

test("backfill script supports dry-run, pacing, backoff on 429, and stops on complete/paused without real calls", async () => {
  const backfill = await import(path.join(root, "scripts/backfill-translations.mjs"));

  const dryOpts = backfill.parseArgs(["--dry-run", "--ui-only", "--lang=ja", "--pace-ms=5000"]);
  assert.equal(dryOpts.dryRun, true);
  assert.equal(dryOpts.maxItems, 0);
  assert.equal(dryOpts.lang, "ja");
  const dryRes = await backfill.runBackfillLoop(dryOpts, { log: () => {} });
  assert.equal(dryRes.stoppedReason, "dry-run");
  assert.equal(dryRes.runs, 0);

  const sleeps = [];
  const responses = [
    { status: 429, ok: false, json: async () => ({}) },
    { status: 200, ok: true, json: async () => ({ uiChunksRun: 2, uiStringsFilled: 80, itemsProcessed: 1, translationsSaved: 16, paused: false }) },
    { status: 200, ok: true, json: async () => ({ uiChunksRun: 0, uiStringsFilled: 0, itemsProcessed: 0, translationsSaved: 0, paused: false }) },
  ];
  let idx = 0;
  const loopRes = await backfill.runBackfillLoop(
    backfill.parseArgs(["--pace-ms=4500", "--max-runs=10"]),
    {
      siteUrl: "https://example.test",
      cronSecret: "test-secret",
      fetch: async () => responses[idx++],
      sleep: async (ms) => { sleeps.push(ms); },
      log: () => {},
    },
  );
  assert.equal(loopRes.stoppedReason, "complete");
  assert.equal(loopRes.runs, 2);
  assert.equal(loopRes.totalUiFilled, 80);
  assert.equal(loopRes.totalContentSaved, 16);
  assert.deepEqual(sleeps, [5000, 4500]);
});

test("Arabic (ar) and Hebrew (he) use dir=rtl and globals.css uses logical directional properties", () => {
  const stringsSrc = read("src/lib/i18n/strings.ts");
  assert.ok(stringsSrc.includes('"ar"') && stringsSrc.includes('"he"'));

  const layoutSrc = read("src/app/layout.tsx");
  assert.ok(layoutSrc.includes("dir={textDirection(lang)}"));

  const langCtxSrc = read("src/contexts/LanguageContext.tsx");
  assert.ok(langCtxSrc.includes("document.documentElement.dir = textDirection(lang)"));

  const css = read("src/app/globals.css");
  assert.ok(css.includes("padding-inline-start: 32px"));
  assert.ok(css.includes("margin-inline-start: auto"));
  assert.ok(css.includes("border-inline-start: 3px solid var(--pin-border)"));
  assert.ok(css.includes("inset-inline-end: 0"));
  assert.ok(css.includes("text-align: start"));
  assert.ok(css.includes("text-align: end"));
  assert.ok(css.includes('[dir="rtl"] .back-link svg'));
});
