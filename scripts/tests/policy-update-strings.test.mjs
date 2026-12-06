import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { toZhTWUi as toZhTW } from "../policies/make-zh-tw.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const load = (l) => JSON.parse(fs.readFileSync(`${root}/src/lib/i18n/${l}.json`, "utf8"));
const J = { en: load("en"), "zh-CN": load("zh-CN"), "zh-TW": load("zh-TW") };
const keysOf = (j) => Object.keys(j).filter((k) => k.startsWith("policyUpdate."));
const LEO = "/home/box/projects/AOE-Hub/files/ivan-policies-2026-12-06/leo-edits-2026-12-06/reconsent-page.md";

test("no policyUpdate.* string has DRAFT, 草稿, a [ placeholder, or 'Terms and Conditions' (条款与条件)", () => {
  for (const [lang, j] of Object.entries(J)) {
    const keys = keysOf(j);
    assert.ok(keys.length >= 10, `${lang} has the policyUpdate keys`);
    for (const k of keys) {
      assert.doesNotMatch(j[k], /DRAFT|草稿|\[|\]|Terms and Conditions|条款与条件|條款與條件/i, `${lang} ${k}`);
    }
  }
});

test("the tick box names the Terms of Use and the Copyright and Takedown Policy, and covers under-18s", () => {
  assert.match(J.en["policyUpdate.consentBox"], /<t>Terms of Use<\/t>.*<y>Copyright and Takedown Policy<\/y>.*under 18.*parent or guardian/);
  assert.match(J["zh-CN"]["policyUpdate.consentBox"], /<t>《使用条款》<\/t>.*<y>《版权与下架政策》<\/y>.*未满 18 岁.*父母或监护人/);
  assert.match(J["zh-TW"]["policyUpdate.consentBox"], /<t>《使用條款》<\/t>.*<y>《版權與下架政策》<\/y>.*未滿 18 歲.*父母或監護人/);
  assert.match(J.en["policyUpdate.privacyNotice"], /<p>Privacy Policy<\/p>/);
  for (const l of ["zh-CN", "zh-TW"]) assert.match(J[l]["policyUpdate.privacyNotice"], /<p>《隐私政策》|<p>《隱私政策》/);
});

test("the keys are the same in all three languages", () => {
  assert.deepEqual(keysOf(J["zh-CN"]).sort(), keysOf(J.en).sort());
  assert.deepEqual(keysOf(J["zh-TW"]).sort(), keysOf(J.en).sort());
});

test("en and zh-CN are exactly Leo's text; zh-TW is the make-zh-tw conversion of zh-CN", { skip: !fs.existsSync(LEO) && "Leo's final file is not on this computer" }, () => {
  const src = fs.readFileSync(LEO, "utf8");
  const block = (name) => src.split(`## ${name}\n`)[1].split("\n## ")[0];
  const parse = (b) => Object.fromEntries(b.split("\n").filter((l) => l.startsWith("policyUpdate.")).map((l) => { const i = l.indexOf(": "); return [l.slice(0, i), l.slice(i + 2).trim()]; }));
  const en = parse(block("English")), cn = parse(block("简体中文"));
  for (const k of Object.keys(en)) {
    assert.equal(J.en[k], en[k], `en ${k}`);
    assert.equal(J["zh-CN"][k], cn[k], `zh-CN ${k}`);
    assert.equal(J["zh-TW"][k], toZhTW(cn[k]), `zh-TW ${k}`);
  }
});

test("the zh-TW summary's CC sentence uses the approved upload-notice wording (均依…分享)", () => {
  const s = J["zh-TW"]["policyUpdate.summary"];
  assert.ok(s.includes("從現在起，您上傳的所有內容均依 CC BY-NC 4.0 分享。"));
  assert.ok(!s.includes("均按") && !s.includes("共享"));
  assert.equal(toZhTW(J["zh-CN"]["policyUpdate.summary"]), s);
});
