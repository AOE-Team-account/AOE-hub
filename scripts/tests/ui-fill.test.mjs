import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  AI_CREATOR_ALLOWLIST,
  CHUNK,
  MAX_FILL_TRIES,
  fillMissingStep,
  maxTranslatedLength,
  normalizeLangCode,
  pickMissing,
  uiKeysForAi,
  validateTranslations,
} from "../../src/lib/translate/ui-fill.ts";

// Everything here uses stand-ins: no database and no AI service is ever called.

const realEn = JSON.parse(fs.readFileSync(new URL("../../src/lib/i18n/en.json", import.meta.url), "utf8"));

const EN = {
  "a.hello": "Hello {name}",
  "a.bold": "Press <b>here</b> now",
  "a.plain": "Save",
  "b.other": "Cancel",
  "creator.panel": "Creator only",
  "creator.didNotWork": "That did not work.",
};

test("the AI build covers every key except Creator-only ones, and creator.didNotWork", () => {
  assert.ok(AI_CREATOR_ALLOWLIST.has("creator.didNotWork"));
  assert.deepEqual(uiKeysForAi(EN), ["a.hello", "a.bold", "a.plain", "b.other", "creator.didNotWork"]);
  const keys = uiKeysForAi(realEn);
  assert.ok("creator.didNotWork" in realEn, "the real key exists");
  assert.ok(keys.includes("creator.didNotWork"));
  const creatorKeys = Object.keys(realEn).filter((k) => k.startsWith("creator."));
  assert.equal(keys.filter((k) => k.startsWith("creator.")).length, 1);
  assert.equal(keys.length, Object.keys(realEn).length - creatorKeys.length + 1);
});

test("validateTranslations keeps only strings with the same {placeholders} and tags", () => {
  const out = {
    "a.hello": "Hola {name}", // good
    "a.bold": "Pulsa <b>aquí</b> ya", // good
    "a.plain": "", // empty
    "b.other": 42, // not a string
  };
  const { good, bad } = validateTranslations(EN, ["a.hello", "a.bold", "a.plain", "b.other"], out);
  assert.deepEqual(good.map((g) => g.key), ["a.hello", "a.bold"]);
  assert.deepEqual(bad, ["a.plain", "b.other"]);
  const second = validateTranslations(EN, ["a.hello", "a.bold"], { "a.hello": "Hola {nombre}", "a.bold": "Pulsa aquí ya" });
  assert.deepEqual(second.good, []);
  assert.deepEqual(second.bad, ["a.hello", "a.bold"]); // renamed placeholder, dropped tag
  assert.deepEqual(validateTranslations(EN, ["a.plain"], null).bad, ["a.plain"]); // unusable answer
  assert.deepEqual(validateTranslations(EN, ["a.plain"], {}).bad, ["a.plain"]); // key left out
});

test("pickMissing skips stored keys and keys given up on, tries fresh keys first, honours the limit", () => {
  const keys = ["k1", "k2", "k3", "k4", "k5"];
  const have = new Set(["k1"]);
  const tries = new Map([["k2", 1], ["k3", MAX_FILL_TRIES], ["k4", 0]]);
  const r = pickMissing(keys, have, tries, 10);
  assert.deepEqual(r.pick, ["k4", "k5", "k2"]); // untried first (stable order), then the retry
  assert.deepEqual(r.fillable, ["k2", "k4", "k5"]);
  assert.equal(r.givenUp, 1);
  assert.deepEqual(pickMissing(keys, have, tries, 2).pick, ["k4", "k5"]);
});

function makeDeps(over = {}) {
  const calls = { translate: [], save: [], failures: [], outcomes: [], taken: 0, refunded: 0 };
  // Stand-in for the rest period kept in the database: 3 unusable answers in a row.
  let badRuns = 0;
  let rest = over.resting === true;
  const stored = new Set(over.have ?? []);
  const deps = {
    async language() { return "language" in over ? over.language : { englishName: "Spanish", status: "ready" }; },
    async haveKeys() { return new Set(stored); },
    async triesFor() { return new Map(Object.entries(over.tries ?? {})); },
    async translate(code, name, input) {
      calls.translate.push({ code, name, input });
      if (over.translate) return over.translate(input);
      return Object.fromEntries(Object.entries(input).map(([k, v]) => [k, `ES:${v}`]));
    },
    async save(code, good) {
      calls.save.push(good);
      if (over.saveFails) return false;
      for (const g of good) stored.add(g.key);
      return true;
    },
    async recordFailures(code, keys) { calls.failures.push(keys); },
    async resting() { return rest; },
    async noteOutcome(code, usable) {
      calls.outcomes.push(usable);
      badRuns = usable ? 0 : badRuns + 1;
      if (badRuns >= 3) { rest = true; badRuns = 0; }
    },
    async takeBudget() { calls.taken++; return over.budget !== false; },
    async refundBudget() { calls.refunded++; },
  };
  return { deps, calls, stored };
}

test("fill: an unknown language is an error; a language still building or failed is left alone", async () => {
  assert.deepEqual(await fillMissingStep(makeDeps({ language: null }).deps, "xx", EN), { ok: false, error: "Unknown language." });
  for (const status of ["building", "failed"]) {
    const { deps, calls } = makeDeps({ language: { englishName: "Spanish", status } });
    assert.deepEqual(await fillMissingStep(deps, "es", EN), { ok: true, filled: 0, remaining: 0 });
    assert.equal(calls.translate.length, 0);
    assert.equal(calls.taken, 0);
  }
});

test("fill: only the missing keys are asked for, checked, saved, and the budget is taken once", async () => {
  const { deps, calls, stored } = makeDeps({ have: ["a.plain", "b.other"] });
  const res = await fillMissingStep(deps, "es", EN);
  assert.deepEqual(res, { ok: true, filled: 3, remaining: 0 });
  assert.deepEqual(Object.keys(calls.translate[0].input).sort(), ["a.bold", "a.hello", "creator.didNotWork"]);
  assert.equal(calls.translate[0].name, "Spanish");
  assert.equal(calls.taken, 1);
  assert.equal(calls.refunded, 0);
  assert.equal(calls.failures.length, 0);
  assert.ok(stored.has("creator.didNotWork"));
  assert.ok(!stored.has("creator.panel")); // Creator-only keys are never asked for
});

test("fill: nothing missing means no AI call and no budget used", async () => {
  const { deps, calls } = makeDeps({ have: uiKeysForAi(EN) });
  assert.deepEqual(await fillMissingStep(deps, "es", EN), { ok: true, filled: 0, remaining: 0 });
  assert.equal(calls.translate.length, 0);
  assert.equal(calls.taken, 0);
});

test("fill: keys that fail the check are counted, not stored, and the rest are kept", async () => {
  const { deps, calls, stored } = makeDeps({
    have: ["a.plain", "b.other", "creator.didNotWork"],
    translate: () => ({ "a.hello": "Hola {nombre}", "a.bold": "Pulsa <b>aquí</b>" }), // first breaks the placeholder
  });
  const res = await fillMissingStep(deps, "es", EN);
  assert.deepEqual(res, { ok: true, filled: 1, remaining: 0 });
  assert.deepEqual(calls.failures, [["a.hello"]]);
  assert.ok(stored.has("a.bold") && !stored.has("a.hello"));
});

test("fill: a key that already failed MAX_FILL_TRIES times is never asked for again", async () => {
  const { deps, calls } = makeDeps({ have: ["a.plain", "b.other", "a.bold", "creator.didNotWork"], tries: { "a.hello": MAX_FILL_TRIES } });
  assert.deepEqual(await fillMissingStep(deps, "es", EN), { ok: true, filled: 0, remaining: 0 });
  assert.equal(calls.translate.length, 0);
  // One try left: it is asked again, fails again and is counted again.
  const second = makeDeps({ have: ["a.plain", "b.other", "a.bold", "creator.didNotWork"], tries: { "a.hello": MAX_FILL_TRIES - 1 }, translate: () => ({ "a.hello": "" }) });
  const res = await fillMissingStep(second.deps, "es", EN);
  assert.deepEqual(res, { ok: true, filled: 0, remaining: 0 });
  assert.deepEqual(second.calls.failures, [["a.hello"]]);
});

test("fill: a provider that is down (no answer) gives the budget back and counts nothing", async () => {
  const busy = makeDeps({ translate: () => { throw new Error("429"); } });
  const r1 = await fillMissingStep(busy.deps, "es", EN);
  assert.equal(r1.ok, false);
  assert.equal(busy.calls.refunded, 1);
  assert.equal(busy.calls.failures.length, 0);
  assert.equal(busy.calls.outcomes.length, 0);
  assert.equal(busy.calls.save.length, 0);
});

test("fill: an answer that arrives but is unusable keeps the budget spent and counts against the keys", async () => {
  for (const answer of [null, {}, { "a.hello": "Sorry, I cannot help" }]) {
    const { deps, calls } = makeDeps({ translate: () => answer });
    const res = await fillMissingStep(deps, "es", EN);
    assert.equal(calls.taken, 1);
    assert.equal(calls.refunded, 0); // paid for, so it stays counted against the daily allowance
    assert.equal(calls.save.length, 0);
    assert.deepEqual(calls.outcomes, [false]);
    assert.ok(calls.failures.length === 1 && calls.failures[0].length > 0, "the keys are counted");
    if (answer === null) assert.equal(res.ok, false);
  }
});

test("fill: three unusable answers in a row rest the language; no AI call or budget while resting", async () => {
  const { deps, calls } = makeDeps({ translate: () => null });
  for (let i = 0; i < 3; i++) await fillMissingStep(deps, "es", EN);
  assert.equal(calls.translate.length, 3);
  const res = await fillMissingStep(deps, "es", EN);
  assert.deepEqual(res, { ok: true, filled: 0, remaining: 0, paused: true });
  assert.equal(calls.translate.length, 3);
  assert.equal(calls.taken, 3);
  const resting = makeDeps({ resting: true });
  assert.equal((await fillMissingStep(resting.deps, "es", EN)).paused, true);
  assert.equal(resting.calls.translate.length, 0);
});

test("fill: a usable answer in between resets the run of unusable ones", async () => {
  let n = 0;
  const { deps, calls } = makeDeps({ translate: (input) => (++n === 3 ? Object.fromEntries(Object.entries(input).map(([k, v]) => [k, v])) : null) });
  for (let i = 0; i < 3; i++) await fillMissingStep(deps, "es", EN);
  assert.deepEqual(calls.outcomes, [false, false, true]);
  assert.equal((await fillMissingStep(deps, "es", EN)).paused, undefined); // not resting
});

test("validate: tags with attributes, javascript: links and over-long values are refused", () => {
  const E = { a: "Press <b>here</b>", b: "Save", c: "Go" };
  const bad = (k, v) => assert.deepEqual(validateTranslations(E, [k], { [k]: v }).bad, [k], v);
  bad("a", "Pulsa <b onclick=x>aquí</b>");
  bad("a", "Pulsa <b>aquí</b><img src=x onerror=alert(1)>");
  bad("b", "<a href=\"javascript:alert(1)\">Guardar</a>");
  bad("b", "JavaScript:alert(1)");
  bad("b", "java script:alert(1)");
  bad("b", "<!-- x -->Guardar");
  bad("b", "x".repeat(maxTranslatedLength("Save") + 1));
  assert.equal(maxTranslatedLength("x".repeat(1000)), 4000);
  assert.deepEqual(validateTranslations(E, ["a"], { a: "Pulsa <b>aquí</b>" }).good.length, 1);
  assert.deepEqual(validateTranslations(E, ["b"], { b: "Guardar si 2 < 3" }).good.length, 1);
});

test("normalizeLangCode maps look-alike codes to the built-in languages and fixes casing", () => {
  for (const c of ["zh", "zh-cn", "ZH-CN", "zh-Hans", "zh-hans-cn", "zh-SG"]) assert.equal(normalizeLangCode(c), "zh-CN", c);
  for (const c of ["zh-tw", "ZH-TW", "zh-Hant", "zh-HK", "zh-hant-tw", "zh-MO"]) assert.equal(normalizeLangCode(c), "zh-TW", c);
  for (const c of ["en", "EN", "en-GB", "en-us"]) assert.equal(normalizeLangCode(c), "en", c);
  assert.equal(normalizeLangCode("pt-br"), "pt-BR");
  assert.equal(normalizeLangCode("ja"), "ja");
  assert.equal(normalizeLangCode("not a code"), null);
  assert.equal(normalizeLangCode("../x"), null);
});

test("fill: a failed save gives the budget back", async () => {
  const { deps, calls } = makeDeps({ saveFails: true });
  assert.equal((await fillMissingStep(deps, "es", EN)).ok, false);
  assert.equal(calls.refunded, 1);
  assert.equal(calls.failures.length, 0);
});

test("fill: when today's allowance is used up nothing is translated and it says paused", async () => {
  const { deps, calls } = makeDeps({ budget: false });
  const res = await fillMissingStep(deps, "es", EN);
  assert.deepEqual(res, { ok: true, filled: 0, remaining: 5 - 0, paused: true });
  assert.equal(calls.translate.length, 0);
  assert.equal(calls.refunded, 0);
});

test("fill: works in blocks of 40 and reports how many untried keys are left", async () => {
  const big = {};
  for (let i = 0; i < 100; i++) big[`k.${String(i).padStart(3, "0")}`] = `Text ${i}`;
  const { deps, calls, stored } = makeDeps();
  const r1 = await fillMissingStep(deps, "es", big);
  assert.equal(CHUNK, 40);
  assert.equal(Object.keys(calls.translate[0].input).length, 40);
  assert.deepEqual(r1, { ok: true, filled: 40, remaining: 60 });
  const r2 = await fillMissingStep(deps, "es", big);
  assert.deepEqual(r2, { ok: true, filled: 40, remaining: 20 });
  const r3 = await fillMissingStep(deps, "es", big);
  assert.deepEqual(r3, { ok: true, filled: 20, remaining: 0 });
  assert.equal(stored.size, 100);
  assert.equal(calls.taken, 3);
  assert.deepEqual(await fillMissingStep(deps, "es", big), { ok: true, filled: 0, remaining: 0 });
});
