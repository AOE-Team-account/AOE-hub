import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { toZhTWUi as toZhTW, taiwanizePolicy } from "../policies/make-zh-tw.mjs";

// Dec 23, 2026: the zh-TW interface now uses Taiwan wording. Carita approved.
const uiTaiwan = (s) => taiwanizePolicy(s)
  .replace(/發佈/g, "發布")
  .replace(/退出登入/g, "登出")
  .replace(/點擊/g, "點選");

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

test("the tick box names the Terms of Use and the Copyright and Takedown Policy, and covers members under the age their country sets for agreeing to an online service on their own", () => {
  assert.match(J.en["policyUpdate.consentBox"], /<t>Terms of Use<\/t>.*<y>Copyright and Takedown Policy<\/y>.*under the age my country sets for agreeing to an online service on my own.*parent or guardian/);
  assert.match(J["zh-CN"]["policyUpdate.consentBox"], /<t>《使用条款》<\/t>.*<y>《版权与下架政策》<\/y>.*可自行同意使用网络服务的年龄.*父母或监护人/);
  assert.match(J["zh-TW"]["policyUpdate.consentBox"], /<t>《使用條款》<\/t>.*<y>《版權與下架政策》<\/y>.*可自行同意使用網路服務的年齡.*父母或監護人/);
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
  // Dec 17, 2026: the summary now says members choose a licence for each upload (default CC BY-NC 4.0). Carita approved.
  const SUMMARY_OLD = {
    en: "From now on, everything you upload is shared under CC BY-NC 4.0.",
    "zh-CN": "从现在起，您上传的所有内容均按 CC BY-NC 4.0 共享。",
  };
  const SUMMARY_NEW = {
    en: "From now on, members choose a licence for each upload, and if none is chosen, CC BY-NC 4.0 applies.",
    "zh-CN": "从现在起，会员为每次上传选择一种许可；如未选择，则适用 CC BY-NC 4.0。",
  };
  // Dec 17, 2026: the age wording now follows the rule "13, or the country's higher digital-consent age".
  const AGE_OLD = { en: "and anyone under 18 needs a parent's or guardian's permission.", "zh-CN": "未满 18 岁的人需要父母或监护人同意。" };
  const AGE_NEW = { en: "and anyone under the age their country sets for agreeing to an online service on their own needs a parent's or guardian's permission.", "zh-CN": "未达到其所在国家规定的可自行同意使用网络服务的年龄的人，需要父母或监护人同意。" };
  const CONSENT_OLD = { en: "If I am under 18, my parent or guardian agrees too.", "zh-CN": "如我未满 18 岁，我的父母或监护人也同意。" };
  for (const k of Object.keys(en)) {
    if (k === "policyUpdate.summary") {
      assert.ok(en[k].includes(AGE_OLD.en) && cn[k].includes(AGE_OLD["zh-CN"]));
      en[k] = en[k].replace(AGE_OLD.en, AGE_NEW.en);
      cn[k] = cn[k].replace(AGE_OLD["zh-CN"], AGE_NEW["zh-CN"]);
    }
    if (k === "policyUpdate.consentBox") {
      assert.ok(en[k].includes(CONSENT_OLD.en) && cn[k].includes(CONSENT_OLD["zh-CN"]));
      en[k] = J.en[k];
      cn[k] = J["zh-CN"][k];
    }
    if (k === "policyUpdate.summary") {
      assert.ok(en[k].includes(SUMMARY_OLD.en) && cn[k].includes(SUMMARY_OLD["zh-CN"]));
      en[k] = en[k].replace(SUMMARY_OLD.en, SUMMARY_NEW.en);
      cn[k] = cn[k].replace(SUMMARY_OLD["zh-CN"], SUMMARY_NEW["zh-CN"]);
    }
    // Dec 21, 2026: operator name is Carita Huang (middle name removed). Carita approved.
    if (k === "policyUpdate.summary") {
      assert.ok(en[k].includes("Carita Huang") && cn[k].includes("Carita Huang"));
    }
    assert.equal(J.en[k], en[k], `en ${k}`);
    assert.equal(J["zh-CN"][k], cn[k], `zh-CN ${k}`);
    // Dec 17, 2026: the approved zh-TW age wording uses Taiwan's 網路 where the conversion gives 網絡.
    assert.equal(J["zh-TW"][k], uiTaiwan(toZhTW(cn[k]).replace(/可自行同意使用網絡服務/g, "可自行同意使用網路服務")).replaceAll("您", "你"), `zh-TW ${k}`);
  }
});

test("the zh-TW summary says members choose a licence for each upload, default CC BY-NC 4.0 (Dec 17)", () => {
  const s = J["zh-TW"]["policyUpdate.summary"];
  assert.ok(s.includes("從現在起，會員為每次上傳選擇一種許可；如未選擇，則適用 CC BY-NC 4.0。"));
  assert.ok(!s.includes("均按") && !s.includes("共享"));
  assert.equal(uiTaiwan(toZhTW(J["zh-CN"]["policyUpdate.summary"]).replace(/可自行同意使用網絡服務/g, "可自行同意使用網路服務")).replaceAll("您", "你"), s);
});
