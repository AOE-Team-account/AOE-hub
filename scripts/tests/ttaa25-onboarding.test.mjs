import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(new URL("../../", import.meta.url).pathname);
const readSrc = (rel) => readFileSync(resolve(ROOT, rel), "utf8");

const { onboardingState } = await import(new URL("../../src/lib/onboarding-gate.ts", import.meta.url).href);
const mock = (result) => ({ rpc: async (fn) => { assert.equal(fn, "my_profile"); if (result instanceof Error) throw result; return result; } });

test("onboarding gate reads onboarded_at through my_profile()", async () => {
  const uid = "u-1";
  assert.equal(await onboardingState(mock({ data: [{ id: uid, onboarded_at: "2026-12-30T00:00:00Z" }], error: null }), uid), "onboarded");
  assert.equal(await onboardingState(mock({ data: [{ id: uid, onboarded_at: null }], error: null }), uid), "not-onboarded");
  // Errors, missing rows and someone else's row fail open as "unknown" (no redirect, no cookie).
  assert.equal(await onboardingState(mock({ data: null, error: { message: "permission denied" } }), uid), "unknown");
  assert.equal(await onboardingState(mock({ data: [], error: null }), uid), "unknown");
  assert.equal(await onboardingState(mock({ data: [{ id: "other", onboarded_at: null }], error: null }), uid), "unknown");
  assert.equal(await onboardingState(mock(new Error("network")), uid), "unknown");
});

test("proxy uses the gate: cookie only when onboarded, redirect only when not onboarded", () => {
  const proxy = readSrc("src/proxy.ts");
  assert.doesNotMatch(proxy, /from\("profiles"\)\.select\("onboarded_at"\)/);
  assert.match(proxy, /onboardingState\(supabase, userId\)/);
  assert.match(proxy, /state === "onboarded"\) \{\s*response\.cookies\.set\("aoe_onboarded"/);
  assert.match(proxy, /state === "not-onboarded"\) \{[\s\S]*?\/onboarding\?next=/);
});

test("AuthContext redirects signed-in members without onboarded_at even without AFTER_SIGN_IN_KEY", () => {
  const ctx = readSrc("src/contexts/AuthContext.tsx");
  assert.match(ctx, /decision\.action === "none"[\s\S]*?!onboardedAt && !isOnboardingWaitPath/);
});

test("onboarding page has no preselected Q1 or Q3 defaults and requires Q1 before continuing", () => {
  const ob = readSrc("src/app/onboarding/page.tsx");
  assert.match(ob, /useState<Situation \| null>\(null\)/);
  assert.match(ob, /useState<Referral \| null>\(null\)/);
  assert.doesNotMatch(ob, /useState<Situation>\("want-to-know-more"\)/);
  assert.doesNotMatch(ob, /useState<Referral>\("unspecified"\)/);
  assert.match(ob, /onboarding\.q1Required/);
});

test("onboarding requires all three questions and has no Skip button (Carita, Dec 30 4:34 PM)", () => {
  const ob = readSrc("src/app/onboarding/page.tsx");
  assert.match(ob, /q1: !situation, q2: reasons\.length === 0, q3: !referral/);
  for (const k of ["onboarding.q1Required", "onboarding.q2Required", "onboarding.q3Required"]) assert.ok(ob.includes(k), k);
  assert.doesNotMatch(ob, /common\.skipForNow/);
  assert.doesNotMatch(ob, /finish\(false\)/);
  // The AI key stays optional: only a typed-in key is checked.
  assert.match(ob, /submitIfFilled/);
  for (const l of ["en", "zh-CN", "zh-TW"]) {
    const d = JSON.parse(readSrc("src/lib/i18n/" + l + ".json"));
    for (const k of ["onboarding.intro", "onboarding.q1Required", "onboarding.q2Required", "onboarding.q3Required"]) assert.ok(d[k], l + " " + k);
  }
});
