import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AGE_GATE_COOKIE, AGE_GATE_COOKIE_MAX_AGE_S, MIN_SIGNUP_AGE, ageCheckDecision,
  ageCheckOutcome, effectiveMinSignupAge, isCrossSiteRequest, minSignupAge,
  parseBirth, passesAgeFromMetadata, passesAgeScreen,
} from "../../src/lib/age.ts";
import { MAX_BIRTH_YEARS_BACK } from "../../src/lib/birth-year-range.js";
import { readFileSync } from "node:fs";

const NOW = new Date(Date.UTC(2026, 11, 6, 12)); // 6 Dec 2026

test("the age limit is 13, or the country's own higher digital-consent age", () => {
  assert.equal(minSignupAge("DE"), 16);
  assert.equal(minSignupAge("fr"), 15);
  assert.equal(minSignupAge("CN"), 14);
  assert.equal(minSignupAge("US"), 13);
  assert.equal(minSignupAge(null), 13);
  assert.equal(effectiveMinSignupAge(13, "IE"), 16);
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
    ["0001", 2000], ["01", "02000"], ["6.0", 2000], [6.5, 2000], [5, "2000.0"],
  ]) assert.equal(passesAgeScreen(m, y, 13, NOW), false, JSON.stringify([m, y]));
  assert.equal(parseBirth(12, 2026, NOW) !== null, true);
  assert.equal(parseBirth(1, 2027, NOW), null); // future
  assert.equal(parseBirth(1, 2026 - 120, NOW) !== null, true);
  assert.equal(parseBirth(1, 2026 - 121, NOW), null);
});

test("strings and numbers both work (form and metadata)", () => {
  assert.equal(passesAgeScreen("5", "2000", 13, NOW), true);
  assert.equal(passesAgeScreen(5, 2000, 13, NOW), true);
  assert.equal(passesAgeScreen("05", "2000", 13, NOW), true); // 1-2 digit month, same as the database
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
    en: "I am 13 or older and meet the minimum age where I live (13, or the higher age my country sets for agreeing to an online service without a parent). I agree to the <t>Terms of Use</t> and the <y>Copyright and Takedown Policy</y>. If I am under 13, or under the higher age my country sets, I have my parent or legal guardian's permission.",
    "zh-CN": "我已年满 13 周岁，并达到我所在地的最低年龄（13 周岁，或我所在国家规定的、无需父母同意即可同意使用线上服务的更高年龄）。我同意《<t>使用条款</t>》和《<y>版权与下架政策</y>》。如我未满 13 周岁，或未满我所在国家规定的更高年龄，我已获得父母或法定监护人的同意。",
    "zh-TW": "我已年滿 13 週歲，並達到我所在地的最低年齡（13 週歲，或我所在國家規定的、無需父母同意即可同意使用線上服務的更高年齡）。我同意《<t>使用條款</t>》和《<y>版權與下架政策</y>》。如我未滿 13 週歲，或未滿我所在國家規定的更高年齡，我已獲得父母或法定監護人的同意。",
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
  assert.match(page, /from "@\/lib\/birth-year-range.js"/);
  assert.doesNotMatch(page, /from "@\/lib\/age"/);
});

test("padded and decimal values are refused, matching the database", () => {
  assert.equal(parseBirth("0001", 2000, NOW), null);
  assert.equal(parseBirth("6.0", 2000, NOW), null);
  assert.equal(parseBirth(6.5, 2000, NOW), null);
  assert.equal(parseBirth(6, "2000.0", NOW), null);
  assert.equal(parseBirth(6, 2000, NOW) !== null, true);
});

test("the route and the hook use max(13, setting) and fail closed on a bad read", () => {
  assert.equal(effectiveMinSignupAge(13), 13);
  assert.equal(effectiveMinSignupAge(16), 16);
  assert.equal(effectiveMinSignupAge(1), 13);
  assert.equal(effectiveMinSignupAge("16"), null);
  assert.equal(effectiveMinSignupAge(16.5), null);
  assert.equal(effectiveMinSignupAge(null), null);
  assert.equal(effectiveMinSignupAge(undefined), null);
  // setting 16: a 14-year-old is refused and the cookie is set
  assert.deepEqual(ageCheckOutcome({ month: 12, year: 2010 }, { data: 16 }, NOW), { status: 200 });
  assert.deepEqual(ageCheckOutcome({ month: 12, year: 2011 }, { data: 16 }, NOW), { status: 403, setCookie: true });
  assert.deepEqual(ageCheckOutcome({ month: 12, year: 2012 }, { data: 13 }, NOW), { status: 200 });
  assert.deepEqual(ageCheckOutcome({ month: 12, year: 2013 }, { data: 13 }, NOW), { status: 200 });
  assert.deepEqual(ageCheckOutcome({ month: 12, year: 2010 }, { data: 16, error: { message: "down" } }, NOW), { status: 500 });
  assert.deepEqual(ageCheckOutcome({ month: 12, year: 2010 }, { data: "16" }, NOW), { status: 500 });
  assert.deepEqual(ageCheckOutcome({ month: 12, year: 2010 }, { data: null }, NOW), { status: 500 });
  const hook = readFileSync(new URL("../../src/app/api/auth-hooks/before-user-created/route.ts", import.meta.url), "utf8");
  assert.match(hook, /effectiveMinSignupAge\(minAge, country\)/);
  assert.match(hook, /http_code: 500/);
  const route = readFileSync(new URL("../../src/app/api/signup/age-check/route.ts", import.meta.url), "utf8");
  assert.match(route, /ageCheckOutcome\(/);
  assert.match(route, /rpc\("minimum_signup_age"\)/);
  assert.match(route, /status === 500/);
});

test("when Sec-Fetch-Site is missing, a different Origin or Referer is cross-site (no cookie)", () => {
  const host = "aoe.ai";
  const okDate = { month: 1, year: 1990, host };
  assert.equal(isCrossSiteRequest({ secFetchSite: "cross-site", host }), true);
  assert.equal(isCrossSiteRequest({ secFetchSite: "same-origin", origin: "https://evil.example", host }), false);
  assert.equal(isCrossSiteRequest({ origin: "https://evil.example", host }), true);
  assert.equal(isCrossSiteRequest({ origin: "null", host }), true);
  assert.equal(isCrossSiteRequest({ origin: "https://aoe.ai", host }), false);
  assert.equal(isCrossSiteRequest({ referer: "https://evil.example/x", host }), true);
  assert.equal(isCrossSiteRequest({ referer: "https://aoe.ai/signup", host }), false);
  // Origin wins over Referer
  assert.equal(isCrossSiteRequest({ origin: "https://evil.example", referer: "https://aoe.ai/signup", host }), true);
  assert.equal(isCrossSiteRequest({ origin: "https://aoe.ai", referer: "https://evil.example/x", host }), false);
  // no Origin and no Referer: keep the previous behaviour
  assert.equal(isCrossSiteRequest({ host }), false);
  assert.deepEqual(ageCheckOutcome({ ...okDate, origin: "https://evil.example" }, { data: 13 }, NOW), { status: 403, setCookie: false });
  assert.deepEqual(ageCheckOutcome({ ...okDate, origin: "null" }, { data: 13 }, NOW), { status: 403, setCookie: false });
  assert.deepEqual(ageCheckOutcome({ month: 12, year: 2014, host, origin: "https://evil.example" }, { data: 13 }, NOW), { status: 403, setCookie: false });
  assert.deepEqual(ageCheckOutcome({ month: 12, year: 2014, host }, { data: 13 }, NOW), { status: 403, setCookie: true });
  // Default ports are the same host (R23-1): Host aoe.ai:443 vs https://aoe.ai, and the other way around.
  assert.equal(isCrossSiteRequest({ host: "aoe.ai:443", origin: "https://aoe.ai" }), false);
  assert.equal(isCrossSiteRequest({ host: "aoe.ai", origin: "https://aoe.ai:443" }), false);
  assert.equal(isCrossSiteRequest({ host: "AOE.AI:443", origin: "https://AOE.AI" }), false);
  assert.equal(isCrossSiteRequest({ host: "aoe.ai:80", origin: "http://aoe.ai" }), false);
  assert.equal(isCrossSiteRequest({ host: "aoe.ai", origin: "http://aoe.ai:80" }), false);
  assert.equal(isCrossSiteRequest({ host: "aoe.ai:80", origin: "http://aoe.ai:80" }), false);
  // A non-default port that does not match is still cross-site.
  assert.equal(isCrossSiteRequest({ host: "aoe.ai:3000", origin: "https://aoe.ai" }), true);
  assert.equal(isCrossSiteRequest({ host: "aoe.ai", origin: "https://aoe.ai:444" }), true);
  assert.equal(isCrossSiteRequest({ host: "aoe.ai:3000", origin: "https://aoe.ai:3000" }), false);
  assert.deepEqual(ageCheckOutcome({ month: 1, year: 1990, host: "aoe.ai:443", origin: "https://aoe.ai" }, { data: 13 }, NOW), { status: 200 });
  assert.deepEqual(ageCheckOutcome({ month: 1, year: 1990, host: "aoe.ai", origin: "https://aoe.ai:443" }, { data: 13 }, NOW), { status: 200 });
  assert.deepEqual(ageCheckOutcome({ month: 1, year: 1990, host: "aoe.ai:80", origin: "http://aoe.ai" }, { data: 13 }, NOW), { status: 200 });
  assert.deepEqual(ageCheckOutcome({ month: 1, year: 1990, host: "aoe.ai:3000", origin: "https://aoe.ai" }, { data: 13 }, NOW), { status: 403, setCookie: false });
});

test("the 120-year range is shared, and the sign-up page does not import the age-limit module", () => {
  assert.equal(MAX_BIRTH_YEARS_BACK, 120);
  const range = readFileSync(new URL("../../src/lib/birth-year-range.js", import.meta.url), "utf8");
  assert.match(range, /export const MAX_BIRTH_YEARS_BACK = 120/);
  assert.doesNotMatch(range, /\b13\b|MIN_SIGNUP_AGE/);
  const mig = readFileSync(new URL("../../supabase/migrations/20261206_26_signup_birth_month_year.sql", import.meta.url), "utf8");
  assert.match(mig, /raw_user_meta_data - 'birth_month' - 'birth_year'/);
});
