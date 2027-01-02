import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

test("1. Garden hint matches the real initial stops (book, lantern, seedling) in all 3 languages with no sunstone mismatch", () => {
  const html = read("public/garden/index.html");
  const site = read("public/garden/site.js");

  assert.doesNotMatch(html, /sunstone/i);
  assert.doesNotMatch(site, /sunstone|太阳石|太陽石/i);
  const dictionaries = Object.fromEntries(["en", "zh-CN", "zh-TW"].map((lang) => [lang, read("public/garden/i18n/" + lang + ".json")]));
  for (const content of Object.values(dictionaries)) assert.doesNotMatch(content, /sunstone|太阳石|太陽石/i);
  assert.match(JSON.parse(dictionaries.en).gardenPrompt, /book.*lantern.*seedling/i);
  assert.match(JSON.parse(dictionaries["zh-CN"]).gardenPrompt, /小书.*灯笼.*小苗/);
  assert.match(JSON.parse(dictionaries["zh-TW"]).gardenPrompt, /小書.*燈籠.*小苗/);
});

test("1b. All 9 garden stops (0..8) have panels, journal entries, triggers, and reliable chapter scroll", () => {
  const html = read("public/garden/index.html");
  const walk = read("public/garden/garden-walk.js");

  for (let i = 0; i < 9; i++) {
    assert.match(html, new RegExp(`data-panel="${i}"`), `missing panel ${i}`);
    assert.match(html, new RegExp(`data-journal-note="${i}"`), `missing journal note ${i}`);
  }
  for (let i = 0; i < 3; i++) {
    assert.match(html, new RegExp(`data-stop="${i}"`), `missing walk-stop ${i}`);
    assert.match(html, new RegExp(`data-discovery="${i}"`), `missing walk-marker ${i}`);
  }
  for (let i = 3; i < 9; i++) {
    assert.match(html, new RegExp(`data-chapter-note="${i}"`), `missing chapter note button ${i}`);
  }
  // Clicking chapter stops 3..8 in the Trail Journal scrolls reliably even when the hash is unchanged
  assert.match(walk, /targetChapter\.scrollIntoView\(/);
});

test("2. Cookie banner is compact and reserves bottom padding so it never overlaps article or About text", () => {
  const cookieTsx = read("src/components/layout/CookieNotice.tsx");
  const globalsCss = read("src/app/globals.css");
  const gardenCss = read("public/garden/style.css");

  assert.match(cookieTsx, /root\.dataset\.cookieNotice\s*=\s*"open"/);
  assert.match(cookieTsx, /--cookie-notice-h/);
  assert.match(cookieTsx, /aoehub\.cookieNoticeDismissed/);
  assert.match(globalsCss, /html\[data-cookie-notice="open"\] \.app,\s*\.app:has\(\.cookie-notice\)\s*\{\s*padding-bottom:/);
  assert.match(gardenCss, /body:has\(\.cookie-notice:not\(\[hidden\]\)\) \.site-footer\s*\{\s*padding-bottom:/);
});

test("3. Detail pages preload cached translations on the server and Translated shows a non-flashing translating state for uncached foreign text", () => {
  const contentTs = read("src/lib/translate/content.ts");
  const translatedTsx = read("src/components/ui/Translated.tsx");
  const expPage = read("src/app/experience/[postId]/page.tsx");
  const filePage = read("src/app/files/[fileId]/page.tsx");
  const buzzPage = read("src/app/buzzora/[postId]/page.tsx");

  assert.match(contentTs, /export async function getCachedTranslations\(/);
  assert.match(translatedTsx, /initialResult\?:\s*ContentResult/);
  assert.match(translatedTsx, /const pendingForeign\s*=\s*result === undefined && !showOriginal && Boolean\(text\.trim\(\)\) && scriptContradictsLanguage\(text, lang\)/);
  assert.match(translatedTsx, /t\("translate\.translating"\)/);

  for (const [name, src] of [
    ["experience/[postId]", expPage],
    ["files/[fileId]", filePage],
    ["buzzora/[postId]", buzzPage],
  ]) {
    assert.match(src, /getCachedTranslations\(/, `${name} should preload cached translations`);
    assert.match(src, /initialResult=/, `${name} should pass initialResult`);
    assert.match(src, /initialLang=\{lang\}/, `${name} should pass initialLang`);
  }
});

test("4. Homepage 3D garden pauses idle ambient redraws, caps mobile pixel/shadow budgets, and decodes textures asynchronously", () => {
  const walk = read("public/garden/garden-walk.js");
  const renderer = read("public/garden/garden-renderer.js");
  const lighting = read("public/garden/garden-lighting.js");

  assert.match(walk, /const IDLE_MS = 4000/);
  assert.match(walk, /rootMargin:\s*"120px 0px"/);
  assert.match(walk, /createGardenRenderer\(canvas,\s*markDirty\)/);
  assert.match(renderer, /maxPixels = width < 680 \? 900000 : 1800000/);
  assert.match(lighting, /image\.decoding = "async"/);
  assert.match(lighting, /compact \? 512 : 1024/);
});

test("5. Language menu preloads ready AI languages on the server and /api/i18n/languages never serves stale cache", () => {
  const layout = read("src/app/layout.tsx");
  const ctx = read("src/contexts/LanguageContext.tsx");
  const api = read("src/app/api/i18n/languages/route.ts");

  assert.match(layout, /listReadyLanguages\(\)/);
  assert.match(layout, /initialLanguages=\{initialLanguages\}/);
  assert.match(ctx, /initialLanguages\?:\s*LanguageOption\[\]/);
  assert.match(api, /export const dynamic = "force-dynamic"/);
  assert.match(api, /"cache-control":\s*"no-store"/);
});
