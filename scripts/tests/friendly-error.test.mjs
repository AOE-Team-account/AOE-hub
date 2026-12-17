import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { friendlyError, friendlyErrorKey, friendlyWriteMessage } from "../../src/lib/i18n/friendly-error.ts";

const read = (p) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const en = JSON.parse(read("src/lib/i18n/en.json"));
const zhCN = JSON.parse(read("src/lib/i18n/zh-CN.json"));
const zhTW = JSON.parse(read("src/lib/i18n/zh-TW.json"));

test("known errors map to a translated message key", () => {
  assert.equal(friendlyErrorKey("Sign in required.", { status: 401 }), "error.signIn");
  assert.equal(friendlyErrorKey("JWT expired"), "error.signIn");
  assert.equal(friendlyErrorKey("Too many links this hour.", { status: 429 }), "error.rateLimit");
  assert.equal(friendlyErrorKey("Please try again in a little while."), "error.rateLimit");
  assert.equal(friendlyErrorKey("Could not send. Please try again.", { status: 500 }), "error.server");
  assert.equal(friendlyErrorKey("Failed to fetch"), "error.network");
  assert.equal(friendlyErrorKey("Only Verified members can pin here."), "error.notAllowed");
  assert.equal(friendlyErrorKey("That video has already been posted.", { status: 409 }), "error.already");
  assert.equal(friendlyErrorKey("Please explain in 10 to 3,000 characters.", { status: 400 }), "error.invalid");
});

test("place-specific rules win, and an unknown error becomes the generic message", () => {
  const extra = [[/notice cannot be pinned/i, "pins.cannotPin"]];
  assert.equal(friendlyErrorKey("An item with a notice cannot be pinned.", { extra }), "pins.cannotPin");
  assert.equal(friendlyErrorKey("something odd inside the database"), "error.generic");
  assert.equal(friendlyErrorKey(undefined), "error.generic");
  assert.equal(friendlyErrorKey(null), "error.generic");
  assert.equal(friendlyErrorKey({ message: "Too many requests" }), "error.rateLimit");
});

test("the raw text is never put in the message", () => {
  const t = (key) => `[${key}]`;
  for (const raw of ["duplicate key value violates unique constraint \"pg_x\" at 10.0.0.5", "secret internal detail xyz", "ECONNRESET stack at /srv/app.js:10"]) {
    const out = friendlyError(t, raw);
    assert.match(out, /^\[error\.[a-zA-Z]+\]$/);
    assert.ok(!out.includes("internal") && !out.includes("pg_x") && !out.includes("srv"));
  }
});

test("every new message exists in en, zh-CN and zh-TW", () => {
  const keys = [
    "error.generic", "error.signIn", "error.rateLimit", "error.server", "error.network", "error.notAllowed", "error.already", "error.invalid",
    "lang.aiMark", "lang.err.name", "lang.err.unrecognised", "lang.err.busy", "lang.err.already", "lang.err.limit", "lang.err.daily", "lang.err.failed",
    "twoStep.startFailed", "pins.cannotPin", "settings.deleteCreator", "video.add.needTitle", "video.add.duplicate", "aiKey.modelLabel", "game.frameTitle",
  ];
  for (const k of keys) for (const [name, table] of [["en", en], ["zh-CN", zhCN], ["zh-TW", zhTW]]) assert.ok(typeof table[k] === "string" && table[k].trim(), `${name} ${k}`);
  assert.equal(en["lang.aiMark"], "(AI)");
  assert.equal(en["game.frameTitle"], "game"); // en readers see what they saw before
  assert.equal(en["aiKey.modelLabel"], "Model name");
});

test("the places that showed raw server text now use friendly messages", () => {
  const places = [
    ["src/components/security/TwoStepPanel.tsx", /setError\((err\.message|err\?\.message)/],
    ["src/components/profile/VerifiedPinsCard.tsx", /setMessage\(error\.message\)/],
    ["src/app/settings/page.tsx", /setDeleteError\(error\.message\)/],
    ["src/components/review/ReviewPanel.tsx", /setError\(err\.message\)/],
    ["src/components/buzzora/StaffTools.tsx", /setMsg\(j\.error \?\?/],
    ["src/components/ui/LanguageSelect.tsx", /setMessage\(first\.error \?\?/],
    ["src/app/copyright/appeal/page.tsx", /setError\(String\(d\.error/],
    ["src/app/copyright/counter-notice/page.tsx", /error: d\.error \|\|/],
    ["src/app/appeal/CopyrightCasesCard.tsx", /error: d\.error \|\|/],
  ];
  for (const [file, rawPattern] of places) {
    const src = read(file);
    assert.doesNotMatch(src, rawPattern, `${file} still shows raw text`);
    assert.match(src, /friendlyError|lang\.err|ADD_FAIL_KEYS/, `${file} uses a friendly message`);
  }
  assert.doesNotMatch(read("src/components/ai/AiKeyForm.tsx"), /aria-label="Model name"/);
  assert.doesNotMatch(read("src/components/files/GamePlayer.tsx"), /title="game"/);
});

test("the AI marker uses the lang.aiMark key in the footer and the language menu, and still covers AI languages only", () => {
  const footer = read("src/components/layout/Footer.tsx");
  assert.match(footer, /machineTranslated && [^\n]*t\("lang\.aiMark"\)[^\n]*t\("common\.machineTranslated"\)/);
  assert.match(read("src/components/ui/LanguageSelect.tsx"), /t\("lang\.aiMark"\)/);
  assert.doesNotMatch(read("src/components/ui/LanguageSelect.tsx"), /" \(AI\)"/);
});

test("the add-language route sends a reason the page can translate", () => {
  const src = read("src/lib/translate/ui-languages.ts");
  for (const reason of ["name", "unrecognised", "busy", "already", "limit", "daily", "failed"]) assert.match(src, new RegExp(`reason: "${reason}"`));
});

test("a refused database write is explained in the reader's language, never the raw text", () => {
  const t = (key) => `[${key}]`;
  // Since Dec 17, 2026 a refusal is "account can't post" only for a real restriction (see comment-fix.test.mjs).
  assert.equal(friendlyWriteMessage(t, { code: "42501", message: "new row violates row-level security policy for table \"comments\"" }), "[error.writeRefused]");
  assert.equal(friendlyWriteMessage(t, { message: "permission denied for table x" }), "[error.writeRefused]");
  assert.equal(friendlyWriteMessage(t, { code: "42501", message: "new row violates row-level security policy" }, { writer: { restrictedUntil: new Date(Date.now() + 3600000).toISOString() } }), "[error.accountCantPost]");
  assert.equal(friendlyWriteMessage(t, { message: "duplicate key value violates unique constraint" }), "[error.already]");
  assert.equal(friendlyWriteMessage(t, null), "[error.generic]");
  for (const k of ["error.accountCantPost", "login.badCredentials", "login.notConfirmed", "signup.passwordWeak"]) {
    assert.ok(en[k] && zhCN[k] && zhTW[k], k);
  }
});
