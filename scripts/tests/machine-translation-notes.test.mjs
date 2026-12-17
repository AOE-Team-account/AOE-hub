import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (p) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const tables = {
  en: JSON.parse(read("src/lib/i18n/en.json")),
  "zh-CN": JSON.parse(read("src/lib/i18n/zh-CN.json")),
  "zh-TW": JSON.parse(read("src/lib/i18n/zh-TW.json")),
};

test("the machine-translation lines exist in en, zh-CN and zh-TW", () => {
  for (const [lang, t] of Object.entries(tables)) {
    for (const key of ["translate.machine", "translate.machineShort", "common.machineTranslated"]) {
      assert.ok(typeof t[key] === "string" && t[key].trim(), `${lang} ${key}`);
    }
  }
  assert.equal(tables.en["translate.machine"], "Machine translation. It may contain mistakes.");
  assert.match(tables["zh-CN"]["translate.machine"], /机器翻译.*错误/);
  assert.match(tables["zh-TW"]["translate.machine"], /機器翻譯.*錯誤/);
});

test("the 'Translated from … · Show original' note carries the may-contain-mistakes line", () => {
  const src = read("src/components/ui/Translated.tsx");
  assert.match(src, /t\("translate\.machine"\)/);
  assert.match(src, /t\("translate\.machineShort"\)/);
});

test("silent translations (notifications, review notices) ask for the small marker", () => {
  // Dec 17, 2026: the bell draws each notification through NotificationRow (NotificationItem.tsx).
  assert.match(read("src/components/layout/TopBar.tsx"), /<NotificationRow n=\{n\} \/>/);
  assert.match(read("src/components/layout/NotificationItem.tsx"), /type="notification"[^\n]*\bmarker\b/);
  assert.match(read("src/components/review/NoticeBox.tsx"), /type="notice"[^\n]*\bmarker\b/);
  assert.match(read("src/components/review/ReviewPanel.tsx"), /type="notice"[^\n]*\bmarker\b/);
});

test("the footer shows the AI marker only for machine-translated interface languages", () => {
  const src = read("src/components/layout/Footer.tsx");
  assert.match(src, /machineTranslated &&[^\n]*common\.machineTranslated/);
});
