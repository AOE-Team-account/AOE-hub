import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const root = new URL("../../", import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), "utf8");

test("onboarding Continue leaves with a full page load and keeps the Saving state", () => {
  const src = read("src/app/onboarding/page.tsx");
  assert.match(src, /window\.location\.assign\(target\)/);
  assert.doesNotMatch(src, /router\.push\(/);
  // saving is only switched off again when something failed (stop()).
  const finish = src.slice(src.indexOf("async function finish()"), src.indexOf("if (!ready)"));
  assert.doesNotMatch(finish, /setSaving\(false\);\s*\n\s*}\s*\n\s*\/\/ The weekly/);
  assert.match(finish, /if \(saveFailed\) \{[\s\S]*setSaveError\(true\)/);
  assert.match(finish, /if \(finishing\.current\) return;/);
});

test("onboarding optional steps are bounded by timeouts", () => {
  const src = read("src/app/onboarding/page.tsx");
  assert.match(src, /withTimeout\(refreshProfile\(\)/);
  assert.match(src, /withTimeout\(\s*fetch\("\/api\/digest\/preferences"/);
  assert.match(src, /submitIfFilled\(\) \?\? true\), KEY_CHECK_TIMEOUT_MS/);
});

test("onboarding save error text exists in all three languages", () => {
  for (const lang of ["en", "zh-CN", "zh-TW"]) {
    const j = JSON.parse(read(`src/lib/i18n/${lang}.json`));
    assert.ok(j["onboarding.saveError"], lang);
  }
});
