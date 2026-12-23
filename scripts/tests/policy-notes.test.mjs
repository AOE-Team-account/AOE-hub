import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

// The policy notes must name English, Simplified Chinese and Traditional Chinese
// as official, and say that the English text controls (wording from Leo Law Advisor).
const load = (f) => JSON.parse(fs.readFileSync(new URL(`../../src/lib/i18n/${f}.json`, import.meta.url), "utf8"));
const en = load("en");
const zhCN = load("zh-CN");
const zhTW = load("zh-TW");

test("policy.englishOfficial says English is the official version, the Chinese versions are for reference only, and English controls (Dec 17)", () => {
  assert.match(en["policy.englishOfficial"], /English version is the official text/);
  assert.match(en["policy.englishOfficial"], /for reference only/);
  assert.match(en["policy.englishOfficial"], /English version controls/);
  assert.match(zhCN["policy.englishOfficial"], /英文版为正式文本/);
  assert.match(zhCN["policy.englishOfficial"], /仅供参考/);
  assert.match(zhCN["policy.englishOfficial"], /以英文版为准/);
  assert.match(zhTW["policy.englishOfficial"], /英文版為正式文字/);
  assert.match(zhTW["policy.englishOfficial"], /僅供參考/);
  assert.match(zhTW["policy.englishOfficial"], /以英文版為準/);
});

test("policy.unofficial and policy.converted say the English text controls, in all three files", () => {
  for (const key of ["policy.unofficial", "policy.converted"]) {
    assert.match(en[key], /English text controls/, `en ${key}`);
    assert.match(zhCN[key], /以英文版为准/, `zh-CN ${key}`);
    assert.match(zhTW[key], /以英文版為準/, `zh-TW ${key}`);
  }
});

test("the old 'English and Chinese texts are the official ones' wording is gone", () => {
  assert.doesNotMatch(en["policy.unofficial"], /English and Chinese/);
  assert.doesNotMatch(en["policy.englishOfficial"], /English and Simplified Chinese\./);
  assert.doesNotMatch(zhCN["policy.unofficial"], /英文和中文文本为准/);
  assert.doesNotMatch(zhTW["policy.unofficial"], /英文和中文文本為準/);
});
