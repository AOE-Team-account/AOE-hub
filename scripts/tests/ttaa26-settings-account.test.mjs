import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const read = (p) => fs.readFileSync(new URL("../../" + p, import.meta.url), "utf8");

test("Settings shows who is signed in, at the top and in the delete dialog", () => {
  const src = read("src/app/settings/page.tsx");
  assert.equal((src.match(/\{signedInLine\}/g) ?? []).length, 2);
  assert.match(src, /auth\.getSession\(\)/);
  assert.doesNotMatch(src, /select\([^)]*email/);
  for (const lang of ["en", "zh-CN", "zh-TW"]) {
    const j = JSON.parse(read(`src/lib/i18n/${lang}.json`));
    assert.match(j["settings.signedInAs"], /\{name\}.*\{email\}/, lang);
  }
});
