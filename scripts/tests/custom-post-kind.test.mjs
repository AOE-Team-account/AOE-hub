import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const root = new URL("../../", import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), "utf8");
const { cleanCustomKind, validCustomKind } = await import(new URL("src/lib/posts/custom-kind.ts", root).href);

test("custom kind: trimmed, plain text, 1 to 30 characters", () => {
  assert.equal(cleanCustomKind("   Garden   club  "), "Garden club");
  assert.equal(cleanCustomKind("<b>hi</b>"), "b hi /b");
  assert.equal(cleanCustomKind("a\nb"), "a b");
  assert.equal(validCustomKind("   "), false);
  assert.equal(validCustomKind("a".repeat(30)), true);
  assert.equal(validCustomKind("a".repeat(31)), false);
  assert.equal(validCustomKind("园艺小组"), true);
});

test("custom kind: form, board filter, tags, edit form and migration 54", () => {
  assert.match(read("src/app/experience/new/page.tsx"), /value: "custom", key: "xnew.cat.custom"/);
  assert.match(read("src/app/experience/ExperienceBoardClient.tsx"), /value: "custom", key: "exp.cat.other"/);
  assert.match(read("src/app/experience/ExperienceBoardClient.tsx"), /post\.customKind/);
  assert.match(read("src/app/experience/[postId]/page.tsx"), /post\.customKind/);
  assert.match(read("src/components/ui/EditContentModal.tsx"), /edit-custom-kind/);
  assert.match(read("src/app/api/my-content/edit/route.ts"), /custom_kind: b\.category === "custom"/);
  assert.match(read("src/lib/moderation/auto-check.ts"), /custom_kind/);
  const mig = read("supabase/migrations/20261217_54_custom_post_kind.sql");
  assert.match(mig, /char_length\(custom_kind\) between 1 and 30/);
  assert.match(mig, /'videos', 'custom'/);
  assert.ok(read("supabase/schema.sql").includes(mig.slice(mig.indexOf("alter table")).trim()));
  assert.equal((read("supabase/schema.sql").match(/^\$[a-z]*\$$/gm) ?? []).length, 0, "every dollar-quote end has its semicolon");
  for (const lang of ["en", "zh-CN", "zh-TW"]) {
    const d = JSON.parse(read(`src/lib/i18n/${lang}.json`));
    for (const k of ["xnew.cat.custom", "xnew.customKind", "xnew.customKindPh", "xnew.customKindHelp", "exp.cat.custom", "exp.cat.other", "edit.kind"]) assert.ok(d[k], `${lang} ${k}`);
  }
});
