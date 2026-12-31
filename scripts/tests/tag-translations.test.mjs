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
  assert.equal(translateCountryTag("Worldwide", "ja"), "全世界");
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

test("legal review: Worldwide wording, short Hong Kong/Macao names, Georgia state context, US-state spacing", async () => {
  const { translateCountryTag } = await import(path.join(root, "src/lib/i18n/country-names.ts"));
  const worldwide = { fi: "Koko maailma", nb: "Hele verden", no: "Hele verden", da: "Hele verden", sv: "Hela världen", pt: "Mundo inteiro", ja: "全世界" };
  for (const [lang, want] of Object.entries(worldwide)) assert.equal(translateCountryTag("Worldwide", lang), want, lang);

  assert.equal(translateCountryTag("Hong Kong", "en"), "Hong Kong");
  assert.equal(translateCountryTag("Hong Kong", "zh-CN"), "香港");
  assert.equal(translateCountryTag("Hong Kong", "zh-TW"), "香港");
  assert.equal(translateCountryTag("Macao", "en"), "Macao");
  assert.equal(translateCountryTag("Macao", "zh-CN"), "澳门");
  assert.equal(translateCountryTag("Macao", "zh-TW"), "澳門");
  for (const lang of ["ja", "ko", "fr", "es", "nl", "pt", "de", "it", "fi", "nb", "sv", "da", "pl", "el", "ar", "he"]) {
    for (const tag of ["Hong Kong", "Macao"]) {
      const got = translateCountryTag(tag, lang);
      assert.doesNotMatch(got, /SAR|SRA|RAS|RAE|R\.A\.S|特别行政|特別行政|특별행정구|Sonderverwaltungs|erityishallinto|إدارية خاصة|מנהלי מיוחד|ΕΔΠ/, `${tag} ${lang}: ${got}`);
    }
  }

  // A bare "Georgia" is the country.
  assert.equal(translateCountryTag("Georgia", "en"), "Georgia");
  assert.equal(translateCountryTag("Georgia", "zh-CN"), "格鲁吉亚");
  // With a US prefix it is the state.
  for (const tag of ["US - Georgia", "United States - Georgia", "US-Georgia"]) {
    assert.equal(translateCountryTag(tag, "zh-CN"), "美国 · 佐治亚州", tag);
    assert.equal(translateCountryTag(tag, "zh-TW"), "美國 · 喬治亞州", tag);
    assert.equal(translateCountryTag(tag, "en"), "United States · Georgia", tag);
  }

  for (const tag of ["US - Texas", "United States - Texas", "US-Texas", "United States – Texas"]) {
    assert.equal(translateCountryTag(tag, "zh-CN"), "美国 · 得克萨斯州", tag);
    assert.equal(translateCountryTag(tag, "en"), "United States · Texas", tag);
  }
});
