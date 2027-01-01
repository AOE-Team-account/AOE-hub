import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const root = new URL("../../", import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), "utf8");

const MIGRATION = "supabase/migrations/20270101_73_onboarding_other.sql";
const sql = read(MIGRATION);
const body = sql.replace(/--.*$/gm, "").replace(/\s+/g, " ").trim().toLowerCase();
const page = read("src/app/onboarding/page.tsx");
const board = read("src/app/experience/ExperienceBoardClient.tsx");

const Q1 = ["homeschooling", "in-school", "unschooling", "want-to-know-more", "new-way-of-learning", "other"];
const Q2 = ["curriculum", "community", "philosophy", "other", "notsure"];

function compile(source) {
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2017 },
  }).outputText;
  const exports = {};
  new Function("exports", js)(exports);
  return exports;
}

function quoted(text) {
  return [...text.matchAll(/'([^']*)'/g)].map((m) => m[1]);
}

function statementCheck(text, name) {
  const start = text.indexOf("add constraint " + name);
  assert.ok(start >= 0, name + " is added");
  const end = text.indexOf(";", start);
  return text.slice(start, end);
}

test("onboarding 'other' migration is one transaction with a 5 second lock timeout", () => {
  assert.match(body, /^begin; set lock_timeout = '5s';/);
  assert.match(body, /commit;$/);
  assert.equal((body.match(/\bbegin;/g) ?? []).length, 1);
  assert.equal((body.match(/\bcommit;/g) ?? []).length, 1);
});

test("onboarding 'other' migration replaces both constraints idempotently", () => {
  for (const name of ["profiles_onboarding_experience_check", "profiles_onboarding_reason_allowed"]) {
    const drop = body.indexOf("alter table public.profiles drop constraint if exists " + name + ";");
    const add = body.indexOf("alter table public.profiles add constraint " + name + " ");
    assert.ok(drop >= 0 && add > drop, name + " is dropped if it exists, then added again");
  }
  assert.equal((body.match(/\bdrop\b/g) ?? []).length, 2);
  assert.doesNotMatch(body, /\b(delete|update|truncate|insert|grant|revoke|policy|drop table|drop column)\b/);
});

test("onboarding 'other' migration keeps every old value, adds 'other', and keeps NULL handling", () => {
  const exp = statementCheck(body, "profiles_onboarding_experience_check");
  assert.match(exp, /check \(onboarding_experience in \(/);
  assert.deepEqual(quoted(exp), Q1);

  const reason = statementCheck(body, "profiles_onboarding_reason_allowed");
  assert.match(reason, /check \(onboarding_reason is null or onboarding_reason <@ array\[/);
  assert.match(reason, /\]::text\[\]\)$/);
  assert.deepEqual(quoted(reason), Q2);

  const prev = read("supabase/migrations/20261214_32_onboarding_reason_multi.sql").replace(/--.*$/gm, "").toLowerCase();
  for (const v of quoted(statementCheck(prev, "profiles_onboarding_reason_allowed"))) {
    assert.ok(Q2.includes(v), "old reason still allowed: " + v);
  }
});

test("fresh-install schemas allow the same onboarding answers", () => {
  for (const f of ["supabase/schema.sql", "supabase/parts/schema-part-1-of-4.sql"]) {
    const s = read(f).toLowerCase();
    const expChecks = [...s.matchAll(/check \(onboarding_experience in \(([^)]*)\)\)/g)];
    const reasonChecks = [...s.matchAll(/check \(onboarding_reason is null or onboarding_reason <@ array\[([^\]]*)\]/g)];
    assert.equal(expChecks.length, 2, f);
    assert.equal(reasonChecks.length, 1, f);
    for (const m of expChecks) assert.deepEqual(quoted(m[1]), Q1, f);
    for (const m of reasonChecks) assert.deepEqual(quoted(m[1]), Q2, f);
  }
});

function options(name) {
  const start = page.indexOf("const " + name);
  assert.ok(start >= 0, name);
  const block = page.slice(start, page.indexOf("];", start));
  return [...block.matchAll(/\{ value: "([^"]+)", label: "([^"]+)" \}/g)].map((m) => [m[1], m[2]]);
}

test("onboarding Q1 and Q2 offer 'Other' as a plain choice in the right place", () => {
  const q1 = options("Q1_KEYS");
  const q2 = options("Q2_KEYS");
  assert.deepEqual(q1.map((o) => o[0]), Q1);
  assert.deepEqual(q2.map((o) => o[0]), Q2);
  assert.deepEqual(q1.at(-1), ["other", "onboarding.q1.other"]);
  assert.deepEqual(q2.at(-2), ["other", "onboarding.q2.other"]);
  assert.deepEqual(q2.at(-1), ["notsure", "onboarding.q2.notSure"]);
  assert.match(read("src/lib/onboarding-reasons.ts"), /export const SITUATIONS = \[[^\]]*"other"\] as const;/);
  assert.deepEqual(options("Q3_KEYS").map((o) => o[0]), ["friend", "web-search", "social-media", "youtube", "other", "unspecified"]);
  assert.doesNotMatch(page, /<textarea|otherText|other_text/);
});

test("onboarding reasons accept 'other' and drop unknown values", () => {
  const r = compile(read("src/lib/onboarding-reasons.ts"));
  assert.deepEqual([...r.REASONS], Q2);
  assert.deepEqual(r.parseReasons(["other"]), ["other"]);
  assert.deepEqual(r.parseReasons("community,other,bogus"), ["community", "other"]);
  assert.deepEqual(r.reasonForColumn(r.toggleReason([], "other")), ["other"]);
  assert.deepEqual(r.toggleReason(["notsure"], "other"), ["other"]);
  assert.deepEqual(r.toggleReason(["other"], "notsure"), ["notsure"]);
  assert.deepEqual(r.reasonForColumn(["notsure"]), ["notsure"]);
});

test("'Other' shows the general exploring welcome card", () => {
  assert.match(board, /type WelcomeSituation = [^;]*"other";/);
  assert.match(board, /const WELCOME_SITUATIONS: WelcomeSituation\[\] = \[[^\]]*"other"\];/);
  assert.match(board, /"want-to-know-more": "welcome\.exploring\.body"/);
  assert.match(board, /\bother: "welcome\.exploring\.body"/);
});

test("'Other' labels exist in English, Simplified Chinese and Traditional Chinese", () => {
  const want = { en: "Other", "zh-CN": "其他", "zh-TW": "其他" };
  for (const [lang, value] of Object.entries(want)) {
    const d = JSON.parse(read("src/lib/i18n/" + lang + ".json"));
    assert.equal(d["onboarding.q1.other"], value, lang);
    assert.equal(d["onboarding.q2.other"], value, lang);
  }
});
