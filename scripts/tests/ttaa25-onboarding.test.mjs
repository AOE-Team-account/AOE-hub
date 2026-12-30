import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(new URL("../../", import.meta.url).pathname);
const readSrc = (rel) => readFileSync(resolve(ROOT, rel), "utf8");

test("proxy redirects signed-in members without onboarded_at to /onboarding?next=...", () => {
  const proxy = readSrc("src/proxy.ts");
  assert.match(proxy, /isOnboardingWaitPath\(p\)/);
  assert.match(proxy, /select\("onboarded_at"\)/);
  assert.match(proxy, /\/onboarding\?next=/);
  assert.match(proxy, /aoe_onboarded/);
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
