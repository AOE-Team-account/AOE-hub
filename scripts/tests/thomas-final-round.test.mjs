import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const root = new URL("../../", import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), "utf8");
const json = (p) => JSON.parse(read(p));

test("(1) dialogs reset text alignment inherited from a right-aligned post header", () => {
  assert.match(read("src/app/globals.css"), /\.modal-overlay, \.modal-box \{ text-align: start; \}/);
});

test("(2) a language chosen in this browser and not yet saved wins over the profile at sign-in", async () => {
  const { signInLanguageDecision } = await import("../../src/lib/i18n/language-choice.ts");
  assert.equal(signInLanguageDecision({ pending: true, profileLang: "zh-TW", currentLang: "en" }), "keep");
  assert.equal(signInLanguageDecision({ pending: true, profileLang: "en", currentLang: "en" }), "none");
  assert.equal(signInLanguageDecision({ pending: false, profileLang: "zh-TW", currentLang: "en" }), "adopt");
  assert.equal(signInLanguageDecision({ pending: false, profileLang: null, currentLang: "en" }), "save");
  assert.equal(signInLanguageDecision({ pending: false, profileLang: "en", currentLang: "en" }), "none");
  const sync = read("src/components/layout/LanguageSync.tsx");
  assert.match(sync, /saveChain/);
  assert.match(sync, /fromProfile: true/);
  assert.match(read("src/contexts/LanguageContext.tsx"), /if \(!opts\?\.fromProfile\) markLanguageChosen\(\)/);
});

test("(3) downloads read the member locally, look up the file side by side, and count after the redirect", () => {
  const r = read("src/app/api/download/[assetId]/route.ts");
  assert.match(r, /getViewerId\(supabase\)/);
  assert.doesNotMatch(r, /auth\.getUser\(\)/);
  assert.match(r, /Promise\.all\(/);
  assert.match(r, /after\(async \(\) => \{/);
  assert.doesNotMatch(r, /Promise\.race/);
  assert.match(read("src/components/layout/TopBar.tsx"), /user\?\.initials \|\| earlyInitials/);
  assert.match(read("src/components/profile/AvatarPicture.tsx"), /\(!loaded \|\| failed\)/);
});

test("(4) the edit dialog and replace button use link wording for link-only posts", () => {
  const m = read("src/components/ui/EditContentModal.tsx");
  assert.match(m, /linksOnly \? "edit\.fileTitleLink" : "edit\.fileTitle"/);
  assert.match(m, /linksOnly \? "upload\.titleLink" : "upload\.title"/);
  assert.match(m, /linksOnly \? "file\.replace\.titleLink" : "file\.replace\.title"/);
  assert.match(m, /linkOnlyPost=\{linksOnly\}/);
  for (const l of ["en", "zh-CN", "zh-TW"]) {
    const d = json("src/lib/i18n/" + l + ".json");
    for (const k of ["edit.fileTitleLink", "file.replace.titleLink", "file.replace.replacingLink", "file.replace.submitLink"]) assert.ok(d[k], l + " " + k);
  }
  // Leo's link texts stay as he wrote them.
  assert.equal(json("src/lib/i18n/en.json")["upload.freeNoticeLink"], "I own the content this link points to, or have the rights to share it under the licence I have chosen (or under CC BY-NC 4.0 if I have not chosen one). I also give AOEhub the licence in section 5.4 to operate the Site.");
});

test("(5) the Chinese board name keeps the brand AOE", () => {
  for (const [l, bad] of [["zh-CN", "始终教育经验分享板"], ["zh-TW", "始終教育經驗分享板"]]) {
    const d = json("src/lib/i18n/" + l + ".json");
    for (const [k, v] of Object.entries(d)) assert.ok(!String(v).includes(bad), l + " " + k);
  }
  assert.equal(json("src/lib/i18n/zh-CN.json")["tabs.experience"], "AOE 经验分享板");
  assert.equal(json("src/lib/i18n/zh-TW.json")["tabs.experience"], "AOE 經驗分享板");
});

test("(6) File Board link-post cards use the same-origin YouTube picture", () => {
  const f = read("src/components/files/FileThumb.tsx");
  assert.match(f, /\/api\/youtube-thumb\//);
  assert.doesNotMatch(f, /ytimg|youtube\.com\/vi/);
});

test("(7b) Permissions-Policy no longer lists bluetooth and keeps the other entries", () => {
  const c = read("next.config.ts");
  const line = c.split("\n").find((l) => l.includes('"Permissions-Policy"'));
  assert.ok(line && !line.includes("bluetooth"));
  for (const f of ["camera=()", "microphone=()", "geolocation=()", "payment=()", "usb=()", "serial=()", "accelerometer=()", "gyroscope=()", "magnetometer=()", "interest-cohort=()"]) assert.ok(line.includes(f), f);
});

test("(8) login, sign-up, settings and policy tab titles follow the language", () => {
  assert.match(read("src/app/login/layout.tsx"), /boardMetadata\("login\.title"\)/);
  assert.match(read("src/app/signup/layout.tsx"), /boardMetadata\("signup\.title"\)/);
  assert.match(read("src/app/settings/layout.tsx"), /boardMetadata\("nav\.settings"\)/);
  assert.match(read("src/app/policy/[slug]/page.tsx"), /lang === "zh-CN" \|\| lang === "zh-TW"/);
  // already fixed earlier: stray "file" label and the space before (machine-translated)
  assert.match(read("src/components/files/FileThumb.tsx"), /assetTypeName\(/);
  assert.match(read("src/components/ui/Translated.tsx"), /" "\}\{t\("translate\.machineShort"\)/);
});
