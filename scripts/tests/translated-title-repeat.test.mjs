import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const root = new URL("../../", import.meta.url);
const preview = await import(new URL("src/lib/text/preview.ts", root).href);

test("translated cards remove a repeated translated title from a post with its own title", () => {
  const original = "Garden science notebook";
  const translated = "[ja]庭の科学ノート";
  assert.equal(
    preview.translatedCardBody(translated + "\n\n[ja]毎週、植物を一つ描きます。", false, original, translated),
    "[ja]毎週、植物を一つ描きます。",
  );
  assert.equal(
    preview.translatedCardBody("庭の  科学ノート。\n毎週、植物を一つ描きます。", false, original, "「庭の科学ノート」"),
    "毎週、植物を一つ描きます。",
  );
  assert.equal(
    preview.translatedCardBody("庭の科学ノート：毎週、植物を一つ描きます。", false, original, "庭の科学ノート"),
    "毎週、植物を一つ描きます。",
  );
  assert.equal(
    preview.translatedCardBody("**GARTEN – Wissenschaftsheft!**\nJede Woche zeichnen wir eine Pflanze.", false, original, "Garten, Wissenschaftsheft"),
    "Jede Woche zeichnen wir eine Pflanze.",
  );
});

test("translated cards keep the original-title fallback and unrelated opening text", () => {
  assert.equal(preview.translatedCardBody("Garden science notebook\nEvery week.", false, "Garden science notebook", "庭の科学ノート"), "Every week.");
  assert.equal(preview.translatedCardBody("毎週、植物を一つ描きます。", false, "Garden science notebook", "庭の科学ノート"), "毎週、植物を一つ描きます。");
  assert.equal(preview.translatedCardBody("Gardening is fun.\nEvery week.", false, "Garden", "Garden"), "Gardening is fun.\nEvery week.");
  assert.equal(preview.translatedCardBody("庭の科学ノート。", false, "Garden science notebook", "庭の科学ノート"), "");
});

test("translated pinned cards also remove punctuation differences in a repeated title", () => {
  const r = preview.pinnedTranslatedParts("Garden science notebook", "Garden science notebook\nEvery week we draw one plant.", {
    title: "庭の科学ノート",
    body: "庭の科学ノート。\n毎週、植物を一つ描きます。",
  });
  assert.deepEqual(r, { title: "庭の科学ノート", preview: "毎週、植物を一つ描きます。" });
});

test("board cards pass the displayed translated title to the body preview", () => {
  const card = fs.readFileSync(new URL("src/components/ui/CardPreview.tsx", root), "utf8");
  assert.match(card, /onTranslated=/);
  assert.match(card, /translatedCardBody\(tr, parts\.titleFromBody, parts\.title, translatedTitle\)/);
});
