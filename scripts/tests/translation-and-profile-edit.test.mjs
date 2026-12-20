import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const root = new URL("../../", import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), "utf8");
const q = await import(new URL("src/lib/translate/quality.ts", root).href);

test("1. echoed output with source_lang !== target_lang is NOT saved as same (judged as failure)", () => {
  const en = "Thanks for sharing this great list of apps!";
  assert.deepEqual(q.judgeAiAnswer(en, { source: "en", text: en }, "zh-CN"), { kind: "fail", reason: "echo" });
  assert.deepEqual(q.judgeAiAnswer(en, { source: null, text: en }, "zh-CN"), { kind: "fail", reason: "echo" });
  assert.deepEqual(q.judgeAiAnswer(en, { source: "en", text: "  " + en + " " }, "fr"), { kind: "fail", reason: "echo" });
  assert.deepEqual(q.judgeAiAnswer(en, undefined, "zh-CN"), { kind: "fail", reason: "missing" });
  // Only a real language match counts as "same".
  assert.deepEqual(q.judgeAiAnswer(en, { source: "en", text: en }, "en"), { kind: "same" });
  assert.deepEqual(q.judgeAiAnswer(en, { source: "en-US", text: en }, "en"), { kind: "same" });
  assert.equal(q.languagesMatch("en", "en-US"), true);
  assert.equal(q.languagesMatch("zh-CN", "zh-TW"), false);
  assert.equal(q.languagesMatch("zh", "zh-CN"), false);
  assert.equal(q.languagesMatch("zh-Hant", "zh-TW"), true);

  // Server never writes a "same" row for a failed verdict; failures become "error".
  const server = read("src/lib/translate/content.ts");
  assert.match(server, /judgeAiAnswer\(b\.text, r, lang\)/);
  assert.ok(!/same \|\| r\.text\.trim\(\) === b\.text\.trim\(\)/.test(server), "old echo-as-same rule must be gone");
  assert.match(server, /status: again\.busy \? "paused" : "error"/);
  // Per-item retry, up to 2 times, skipping providers already tried; logs carry no user text.
  assert.match(server, /const ITEM_RETRIES = 2;/);
  assert.match(server, /skipProviders/);
  assert.match(read("src/lib/ai/server/hub-ai.ts"), /skipProviders\?: readonly string\[\]/);
  const logLines = server.split("\n").filter((l) => l.includes("console.warn(\"Content translation"));
  assert.ok(logLines.length >= 2);
  for (const l of logLines) assert.ok(!/b\.text|answer\.text|r\.text/.test(l), "log must not include user text");
});

test("2. script sanity check", () => {
  // Chinese target, Latin source: output needs Chinese characters.
  assert.equal(q.scriptLooksTranslated("Great list of apps", "Great list of apps", "zh-CN"), false);
  assert.equal(q.scriptLooksTranslated("Great list of apps", "Liste géniale", "zh-TW"), false);
  assert.equal(q.scriptLooksTranslated("Great list of apps", "很棒的应用列表", "zh-CN"), true);
  assert.equal(q.scriptLooksTranslated("Great list of apps", "很棒的應用列表", "zh-TW"), true);
  // Latin target, Chinese source: mostly-Chinese output is rejected.
  assert.equal(q.scriptLooksTranslated("这是一个很好的清单", "这是一个很好的清单列表", "fr"), false);
  assert.equal(q.scriptLooksTranslated("这是一个很好的清单", "Ceci est une bonne liste", "fr"), true);
  assert.equal(q.scriptLooksTranslated("这是一个很好的清单", "This is a good list", "en"), true);
  assert.equal(q.scriptLooksTranslated("这是一个很好的清单", "Das ist eine gute Liste", "de"), true);
  // Unrelated pairs are not judged.
  assert.equal(q.scriptLooksTranslated("Bonjour tout le monde", "Hello everyone", "en"), true);
  assert.deepEqual(q.judgeAiAnswer("Great list of apps", { source: "en", text: "Super liste" }, "zh-CN"), { kind: "fail", reason: "script" });
  // UI helper: suspicious "same" detection.
  assert.equal(q.scriptContradictsLanguage("Thanks for sharing", "zh-CN"), true);
  assert.equal(q.scriptContradictsLanguage("谢谢分享", "zh-CN"), false);
  assert.equal(q.scriptContradictsLanguage("谢谢分享大家", "en"), true);
  assert.equal(q.scriptContradictsLanguage("Thanks", "en"), false);
  assert.equal(q.scriptContradictsLanguage("12345", "zh-CN"), false);
});

test("3. mismatched cached 'same' row is ignored on cache read", () => {
  assert.equal(q.cachedSameIsTrustworthy("en", "zh-CN", "Thanks"), false);
  assert.equal(q.cachedSameIsTrustworthy("en", "fr", "Thanks"), false);
  assert.equal(q.cachedSameIsTrustworthy("zh-CN", "zh-TW", "谢谢"), false);
  assert.equal(q.cachedSameIsTrustworthy("en", "en", "Thanks"), true);
  assert.equal(q.cachedSameIsTrustworthy("en-US", "en", "Thanks"), true);
  assert.equal(q.cachedSameIsTrustworthy(null, "zh-CN", "Thanks for sharing"), false);
  assert.equal(q.cachedSameIsTrustworthy("", "zh-CN", "谢谢分享"), true);
  assert.equal(q.cachedSameIsTrustworthy(null, "en", "谢谢分享大家"), false);
  const server = read("src/lib/translate/content.ts");
  assert.match(server, /translated, method"\)/);
  assert.match(server, /hit\.method !== "same" \|\| cachedSameIsTrustworthy\(hit\.source_lang, lang, text\)/);
  assert.match(server, /hit\.source_hash === hash && sameTrusted/);
  assert.match(server, /memHit\.text \|\| cachedSameIsTrustworthy\(memHit\.source, lang, text\)/);
  // Signed-out visitors still only read saved translations.
  assert.match(server, /if \(opts\.cacheOnly\)/);
});

test("4. comment translation into zh-CN succeeds and returns translated text", () => {
  const comment = "Thanks for sharing this great list of apps!";
  const v = q.judgeAiAnswer(comment, { source: "en", text: "感谢分享这份很棒的应用清单！" }, "zh-CN");
  assert.deepEqual(v, { kind: "translated" });
  const server = read("src/lib/translate/content.ts");
  // Rich-HTML comments still fall back to body_html text.
  assert.match(server, /\["comment", "comments", "id, body, body_html"\]/);
  assert.match(server, /accept\(b, verdict\.kind, r!\)/);
  assert.match(server, /method: "ai"/);
});

test("5. edit invalidation deletes cached content_translations on post/file/comment edit", () => {
  const helper = read("src/lib/translate/invalidate.ts");
  assert.match(helper, /from\("content_translations"\)\s*\.delete\(\)\s*\.eq\("item_type", itemType\)\s*\.eq\("item_id", itemId\)/);
  const edit = read("src/app/api/my-content/edit/route.ts");
  assert.match(edit, /import \{ invalidateTranslations \} from "@\/lib\/translate\/invalidate"/);
  assert.match(edit, /await invalidateTranslations\(svc, kind === "file" \? "file" : "experience-post", id\);/);
  // Only after the save succeeded.
  assert.ok(edit.indexOf("Could not save.") < edit.indexOf("await invalidateTranslations"));
  const comment = read("src/app/api/comments/[id]/route.ts");
  assert.match(comment, /await invalidateTranslations\(svc, "comment", id\);/);
  assert.ok(comment.indexOf("Comment not found or not yours.") < comment.indexOf("await invalidateTranslations"));
});

test("6. EditContentModal closes on save and resets busy; Profile shows Saved; card menu Edit still works", () => {
  const modal = read("src/components/ui/EditContentModal.tsx");
  const save = modal.slice(modal.indexOf("async function save()"), modal.indexOf("return (\n    <Modal"));
  assert.match(save, /try \{/);
  assert.match(save, /\} catch \{\s*setError\(t\("edit\.networkError"\)\);\s*\} finally \{\s*setBusy\(false\);\s*\}/);
  const saved = save.indexOf("onSaved({");
  const closed = save.indexOf("onClose();");
  assert.ok(saved > 0 && closed > saved, "onClose() must run after onSaved(...)");

  const profile = read("src/app/profile/page.tsx");
  const cb = profile.slice(profile.indexOf("onSaved={({ title, text }) => {"), profile.indexOf("onSaved={({ title, text }) => {") + 900);
  assert.match(cb, /setEditingItem\(null\);/);
  assert.match(cb, /router\.refresh\(\);/);
  assert.match(cb, /setSavedNotice\(true\);/);
  assert.match(cb, /setTimeout\(\(\) => setSavedNotice\(false\), 3000\)/);
  assert.match(profile, /savedNotice &&/);
  assert.match(profile, /t\("edit\.saved"\)/);

  const menu = read("src/components/ui/ItemMenu.tsx");
  assert.match(menu, /onSaved=\{\(\) => \{ setEditing\(false\); router\.refresh\(\); \}\}/);

  for (const lang of ["en", "zh-CN", "zh-TW"]) {
    const table = JSON.parse(read("src/lib/i18n/" + lang + ".json"));
    assert.ok(table["edit.saved"], lang + " edit.saved");
    assert.ok(table["edit.networkError"], lang + " edit.networkError");
  }
});

test("7. browser cache: v2 key, per-item cooldown, retry asks again", () => {
  const client = read("src/lib/i18n/content-client.ts");
  assert.match(client, /const STORAGE_KEY = "aoe_tr_cache_v2";/);
  assert.ok(!client.includes("aoe_tr_cache_v1"));
  assert.match(client, /pausedUntil\.set\(c\.slot, Date\.now\(\) \+ 30_000\)/);
  assert.ok(!client.includes("pausedUntil.set(lang"));
  assert.match(client, /if \(known && !force\) return Promise\.resolve\(known\);/);
  const ui = read("src/components/ui/Translated.tsx");
  assert.equal((ui.match(/suspiciousSame/g) ?? []).length >= 4, true);
});

test("8. Migration 67 cleans bad 'same' rows and is data-only", () => {
  const mig = read("supabase/migrations/20261220_67_clean_bad_translations.sql");
  assert.match(mig, /source_hash = '840585d986be04ee'/);
  assert.match(mig, /method = 'same'/);
  assert.ok(!/create (table|function|index)|alter table|drop /i.test(mig), "migration 67 must be data cleanup only");
});
