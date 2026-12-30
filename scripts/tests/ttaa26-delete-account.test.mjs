import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const read = (p) => fs.readFileSync(new URL("../../" + p, import.meta.url), "utf8");

test("after deleting the account, no remote logout call is made and a goodbye note is left", () => {
  const fast = read("src/lib/auth/sign-out-fast.ts");
  assert.match(fast, /if \(stored\.accessToken && options\?\.notifyServer !== false\)/);
  const auth = read("src/contexts/AuthContext.tsx");
  const fn = auth.slice(auth.indexOf("function signOutAfterAccountDeleted"), auth.indexOf("function consumePendingReturn"));
  assert.match(fn, /notifyServer: false/);
  assert.match(fn, /ACCOUNT_DELETED_KEY/);
  assert.match(read("src/app/settings/page.tsx"), /signOutAfterAccountDeleted\(\);/);
  assert.match(read("src/components/layout/AppShell.tsx"), /<AccountDeletedNotice \/>/);
  for (const lang of ["en", "zh-CN", "zh-TW"]) assert.ok(JSON.parse(read(`src/lib/i18n/${lang}.json`))["settings.accountDeleted"], lang);
});
