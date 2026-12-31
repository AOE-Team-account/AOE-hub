import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

test("translateCountryTag localizes countries via Intl.DisplayNames across languages", async () => {
  const { translateCountryTag } = await import(path.join(root, "src/lib/i18n/country-names.ts"));

  assert.equal(translateCountryTag("United States", "en"), "United States");
  assert.equal(translateCountryTag("United States", "zh-CN"), "美国");
  assert.equal(translateCountryTag("United States", "zh-TW"), "美國");
  assert.equal(translateCountryTag("France", "fr"), "France");
  assert.equal(translateCountryTag("United States", "fr"), "États-Unis");
  assert.equal(translateCountryTag("India", "ja"), "インド");
  assert.equal(translateCountryTag("Maldives", "zh-TW"), "馬爾地夫");
  assert.equal(translateCountryTag("Italy", "zh-TW"), "義大利");
  assert.equal(translateCountryTag("New Zealand", "zh-TW"), "紐西蘭");
  assert.equal(translateCountryTag("Germany", "ar"), "ألمانيا");
  assert.equal(translateCountryTag("France", "he"), "צרפת");
  assert.equal(translateCountryTag("UK", "zh-CN"), "英国");
  assert.equal(translateCountryTag("USA", "es"), "Estados Unidos");
});

test("translateCountryTag localizes Worldwide and US states with Taiwan wording for zh-TW", async () => {
  const { translateCountryTag, US_STATE_NAMES } = await import(path.join(root, "src/lib/i18n/country-names.ts"));

  assert.equal(Object.keys(US_STATE_NAMES).length, 51, "50 US states + DC");
  assert.equal(translateCountryTag("Worldwide", "en"), "Worldwide");
  assert.equal(translateCountryTag("Worldwide", "zh-CN"), "全球");
  assert.equal(translateCountryTag("Worldwide", "zh-TW"), "全球");
  assert.equal(translateCountryTag("Worldwide", "fr"), "Monde entier");
  assert.equal(translateCountryTag("Worldwide", "ja"), "世界各国");
  assert.equal(translateCountryTag("Worldwide", "ar"), "حول العالم");
  assert.equal(translateCountryTag("Worldwide", "he"), "ברחבי העולם");

  assert.equal(translateCountryTag("Texas", "zh-CN"), "得克萨斯州");
  assert.equal(translateCountryTag("Texas", "zh-TW"), "德克薩斯州");
  assert.equal(translateCountryTag("New Jersey", "zh-CN"), "新泽西州");
  assert.equal(translateCountryTag("New Jersey", "zh-TW"), "紐澤西州");
  assert.equal(translateCountryTag("Connecticut", "zh-TW"), "康乃狄克州");
  assert.equal(translateCountryTag("US - California", "zh-TW"), "美國 · 加利福尼亞州");
  assert.equal(translateCountryTag("Unknown Place", "fr"), "Unknown Place");
});

test("Buzzora board, dropdown, and post page use translateCountryTag while keeping English filter value", () => {
  const board = read("src/app/buzzora/BuzzoraBoardClient.tsx");
  assert.ok(board.includes("<option key={c} value={c}>{translateCountryTag(c, lang)}</option>"));
  assert.ok(board.includes("translateCountryTag(post.country, lang)"));

  const postPage = read("src/app/buzzora/[postId]/page.tsx");
  assert.ok(postPage.includes("translateCountryTag(post.country, lang)"));
});

test("pickMissing prioritizes missing badge and tag keys for AI-added languages", async () => {
  const { pickMissing, isBadgeOrTagKey, uiKeysForAi } = await import(path.join(root, "src/lib/translate/ui-fill.ts"));
  const en = JSON.parse(read("src/lib/i18n/en.json"));
  const aiKeys = new Set(uiKeysForAi(en));

  for (const key of ["badge.madeWithAi", "files.media.codeSkill", "files.badge.original", "exp.cat.question", "buzz.tab.news", "game.playable"]) {
    assert.ok(aiKeys.has(key), `${key} must be included for AI languages`);
    assert.ok(isBadgeOrTagKey(key), `${key} must be recognized as a badge/tag key`);
  }

  const res = pickMissing(["nav.home", "badge.madeWithAi", "common.save", "files.media.codeSkill"], new Set(), new Map(), 2);
  assert.deepEqual(res.pick, ["badge.madeWithAi", "files.media.codeSkill"]);
});
