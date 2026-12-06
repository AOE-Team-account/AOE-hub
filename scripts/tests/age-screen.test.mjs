import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AGE_GATE_COOKIE, AGE_GATE_COOKIE_MAX_AGE_S, MIN_SIGNUP_AGE, ageCheckDecision,
  minSignupAge, parseBirth, passesAgeFromMetadata, passesAgeScreen,
} from "../../src/lib/age.ts";
import { readFileSync } from "node:fs";

const NOW = new Date(Date.UTC(2026, 11, 6, 12)); // 6 Dec 2026

test("the age limit is one constant, the same for every region today", () => {
  assert.equal(MIN_SIGNUP_AGE, 13);
  assert.equal(minSignupAge(), 13);
  assert.equal(minSignupAge("CA-QC"), 13);
});

test("boundary months: the whole 13th birthday month counts", () => {
  assert.equal(passesAgeScreen(12, 2013, 13, NOW), true);  // turns 13 this month
  assert.equal(passesAgeScreen(1, 2013, 13, NOW), true);   // turned 13 in January
  assert.equal(passesAgeScreen(11, 2013, 13, NOW), true);
  assert.equal(passesAgeScreen(12, 2014, 13, NOW), false); // 12 years 0 months
  assert.equal(passesAgeScreen(1, 2014, 13, NOW), false);  // turns 13 next month
  assert.equal(passesAgeScreen(11, 2014, 13, NOW), false); // turns 13 in 2027 (11 months away)
  assert.equal(passesAgeScreen(6, 2026, 13, NOW), false);  // a baby
  // year-boundary: in January the December 13 years ago is still not old enough? it is (13y1m)
  const jan = new Date(Date.UTC(2026, 0, 15));
  assert.equal(passesAgeScreen(1, 2013, 13, jan), true);
  assert.equal(passesAgeScreen(2, 2013, 13, jan), false);
  assert.equal(passesAgeScreen(12, 2012, 13, jan), true);
});

test("a higher limit (the hub setting) is honoured", () => {
  assert.equal(passesAgeScreen(12, 2013, 14, NOW), false);
  assert.equal(passesAgeScreen(12, 2012, 14, NOW), true);
});

test("missing, invalid, future and absurd dates are refused", () => {
  for (const [m, y] of [
    [undefined, undefined], [null, 2000], [5, undefined], ["", ""], ["abc", "2000"], [0, 2000], [13, 2000],
    [1.5, 2000], [-1, 2000], [5, 20000], [5, 1800], [5, 1900], [1, 2027], [12, 2026 + 1], [5, {}], [[5], [2000]],
    [NaN, 2000], [Infinity, 2000], ["5 ", "2000"], ["5e0", "2000"],
  ]) assert.equal(passesAgeScreen(m, y, 13, NOW), false, JSON.stringify([m, y]));
  assert.equal(parseBirth(12, 2026, NOW) !== null, true);
  assert.equal(parseBirth(1, 2027, NOW), null); // future
  assert.equal(parseBirth(1, 2026 - 120, NOW) !== null, true);
  assert.equal(parseBirth(1, 2026 - 121, NOW), null);
});

test("strings and numbers both work (form and metadata)", () => {
  assert.equal(passesAgeScreen("5", "2000", 13, NOW), true);
  assert.equal(passesAgeScreen(5, 2000, 13, NOW), true);
});

test("hook: metadata without the fields, or with an under-13 date, is refused", () => {
  assert.equal(passesAgeFromMetadata(undefined, 13, NOW), false);
  assert.equal(passesAgeFromMetadata({}, 13, NOW), false);
  assert.equal(passesAgeFromMetadata({ name: "x", age_attested_min: 18 }, 13, NOW), false); // the old form's field no longer counts
  assert.equal(passesAgeFromMetadata({ birth_month: 5 }, 13, NOW), false);
  assert.equal(passesAgeFromMetadata({ birth_year: 2000 }, 13, NOW), false);
  assert.equal(passesAgeFromMetadata({ birth_month: 12, birth_year: 2014 }, 13, NOW), false);
  assert.equal(passesAgeFromMetadata({ birth_month: 12, birth_year: 2013 }, 13, NOW), true);
  assert.equal(passesAgeFromMetadata({ birth_month: "12", birth_year: "2013" }, 13, NOW), true);
});

test("hook source uses the age check and the field names the form sends", () => {
  const hook = readFileSync(new URL("../../src/app/api/auth-hooks/before-user-created/route.ts", import.meta.url), "utf8");
  assert.match(hook, /passesAgeFromMetadata\(meta, min\)/);
  assert.match(hook, /"age_refused"/);
  assert.doesNotMatch(hook, /age_attested_min/);
  const page = readFileSync(new URL("../../src/app/signup/page.tsx", import.meta.url), "utf8");
  assert.match(page, /birth_month: Number\(birthMonth\), birth_year: Number\(birthYear\)/);
  assert.doesNotMatch(page, /age_attested_min|\b13\b|MIN_SIGNUP_AGE|minSignupAge/);
});

test("age check: pass, refuse with cookie, cookie keeps refusing, cross-site sets nothing", () => {
  assert.deepEqual(ageCheckDecision({ month: 12, year: 2013 }, 13, NOW), { ok: true, setCookie: false });
  assert.deepEqual(ageCheckDecision({ month: 12, year: 2014 }, 13, NOW), { ok: false, setCookie: true });
  assert.deepEqual(ageCheckDecision({}, 13, NOW), { ok: false, setCookie: true });
  // after a refusal the cookie comes back: a valid date is now refused too
  const cookie = `a=b; ${AGE_GATE_COOKIE}=1; c=d`;
  assert.deepEqual(ageCheckDecision({ cookieHeader: cookie, month: 1, year: 1990 }, 13, NOW), { ok: false, setCookie: true });
  // a different cookie value or name does not count
  assert.equal(ageCheckDecision({ cookieHeader: `${AGE_GATE_COOKIE}=0`, month: 1, year: 1990 }, 13, NOW).ok, true);
  assert.equal(ageCheckDecision({ cookieHeader: `x${AGE_GATE_COOKIE}=1`, month: 1, year: 1990 }, 13, NOW).ok, true);
  assert.deepEqual(ageCheckDecision({ secFetchSite: "cross-site", month: 12, year: 2014 }, 13, NOW), { ok: false, setCookie: false });
  assert.equal(ageCheckDecision({ secFetchSite: "same-origin", month: 1, year: 1990 }, 13, NOW).ok, true);
  assert.equal(AGE_GATE_COOKIE, "aoe_age_gate");
  assert.equal(AGE_GATE_COOKIE_MAX_AGE_S, 31536000);
});

test("the route sets an httpOnly one-year cookie and its message does not name the limit", () => {
  const route = readFileSync(new URL("../../src/app/api/signup/age-check/route.ts", import.meta.url), "utf8");
  assert.match(route, /httpOnly: true/);
  assert.match(route, /maxAge: AGE_GATE_COOKIE_MAX_AGE_S/);
  assert.match(route, /sameSite: "lax"/);
  assert.doesNotMatch(route, /error: "[^"]*\d/);
});

test("the sign-up form shows no age limit and starts blank (all three languages)", () => {
  const agree = {
    en: "I agree to the <t>Terms of Use</t> and the <y>Copyright and Takedown Policy</y>. If I am under 18, or under the age of majority where I live, I have my parent or legal guardian's permission.",
    "zh-CN": "我同意《<t>使用条款</t>》和《<y>版权与下架政策</y>》。如我未满 18 周岁，或未满我所在地的成年年龄，我已获得父母或法定监护人的同意。",
    "zh-TW": "我同意《<t>使用條款</t>》和《<y>版權與下架政策</y>》。如我未滿 18 周歲，或未滿我所在地的成年年齡，我已獲得父母或法定監護人的同意。",
  };
  for (const l of ["en", "zh-CN", "zh-TW"]) {
    const t = JSON.parse(readFileSync(new URL(`../../src/lib/i18n/${l}.json`, import.meta.url), "utf8"));
    assert.equal(t["signup.agreeTerms"], agree[l]);
    for (const k of ["signup.birthLabel", "signup.birthMonth", "signup.birthYear", "signup.ageRefused"]) {
      assert.ok(t[k], `${l} ${k}`);
      assert.doesNotMatch(t[k], /13|18|十三|十八|年满|年滿|at least|older/i, `${l} ${k}`);
    }
    assert.equal("signup.agree" in t, false);
  }
  const page = readFileSync(new URL("../../src/app/signup/page.tsx", import.meta.url), "utf8");
  assert.match(page, /useState\(""\);\n\s*const \[birthYear, setBirthYear\] = useState\(""\)/);
  assert.match(page, /now - i/); // years run from this year backwards
});
