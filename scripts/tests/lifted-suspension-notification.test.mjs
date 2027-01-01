import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

const root = new URL("../../", import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), "utf8");

test("old and new lifted-suspension notifications use the reviewed translations", async () => {
  const source = read("src/lib/notifications/text.ts")
    .replace(/import type .*?;/g, "")
    .replace('import { reasonText } from "@/lib/i18n/reasons";', "const reasonText = () => '';");
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } }).outputText;
  const { notificationText } = await import("data:text/javascript;base64," + Buffer.from(js).toString("base64"));

  const expected = {
    en: "Your suspension was lifted. You can use your account again. Past warnings stay on your record.",
    "zh-CN": "你的账号已解除暂停，可以再次使用了。过去的警告仍会保留在记录中。",
    "zh-TW": "你的帳號已解除暫停，可以再次使用了。過去的警告仍會保留在紀錄中。",
  };
  for (const [lang, text] of Object.entries(expected)) {
    const d = JSON.parse(read("src/lib/i18n/" + lang + ".json"));
    const t = (key) => d[key];
    for (const body of ["Your suspension was lifted. You can use your account again.", expected.en]) {
      assert.equal(notificationText(t, { body, kind: "account-restored" }), text);
    }
    assert.equal(notificationText(t, { body: "Your account was restored.", kind: "account-restored" }), d["notif.accountRestoredOnly"]);
  }

  const migration = read("supabase/migrations/20270101_76_lifted_suspension_notification.sql");
  assert.ok(migration.includes(expected.en));
  for (const f of ["supabase/schema.sql", "supabase/parts/schema-part-4-of-4.sql"]) {
    assert.ok(read(f).includes("20270101_76_lifted_suspension_notification.sql"), f);
  }
});
