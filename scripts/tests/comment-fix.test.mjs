import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const root = new URL("../../", import.meta.url);
const { friendlyWriteKey } = await import(new URL("src/lib/i18n/friendly-error.ts", root).href);
const read = (f) => fs.readFileSync(new URL(f, root), "utf8");
const rls = { code: "42501", message: 'new row violates row-level security policy for table "comments"' };

test("Comment fix: a refusal is 'account can't post' only for a real restriction or suspension", () => {
  // Since migration 56 (Dec 18, 2026) the Creator can comment and post, so it gets the normal reasons.
  assert.equal(friendlyWriteKey(rls, { isCreator: true, accountStatus: "active" }), "error.notAllowed");
  assert.equal(friendlyWriteKey(rls, { isCreator: true, accountStatus: "active", restrictedUntil: new Date(Date.now() + 86400000).toISOString() }), "error.accountCantPost");
  assert.equal(friendlyWriteKey(rls, { isCreator: false, accountStatus: "active", restrictedUntil: new Date(Date.now() + 86400000).toISOString() }), "error.accountCantPost");
  assert.equal(friendlyWriteKey(rls, { isCreator: false, accountStatus: "suspended" }), "error.accountCantPost");
  assert.equal(friendlyWriteKey(rls, { isCreator: false, accountStatus: "active", restrictedUntil: new Date(Date.now() - 86400000).toISOString() }), "error.notAllowed");
  assert.equal(friendlyWriteKey(rls, { isCreator: false, accountStatus: "active" }), "error.notAllowed");
  assert.equal(friendlyWriteKey(rls), "error.writeRefused");
});

test("Comment fix: blocked links, rate limits and bad input keep their own messages", () => {
  const w = { isCreator: false, accountStatus: "active" };
  assert.equal(friendlyWriteKey({ code: "P0001", message: "This contains a link that is on the hub's block list, so it cannot be posted." }, w), "error.blockedContent");
  assert.equal(friendlyWriteKey({ code: "P0001", message: "You are commenting very quickly. Please wait a few minutes." }, w), "error.rateLimit");
  assert.equal(friendlyWriteKey({ code: "23514", message: "invalid input" }, w), "error.invalid");
});

test("Comment fix: comment, reply, post and AI question forms pass who is writing", () => {
  assert.equal((read("src/components/discussion/Discussion.tsx").match(/writer: user \?\? undefined/g) ?? []).length, 3);
  assert.match(read("src/components/ai/AiFab.tsx"), /writer: user \?\? undefined/);
  assert.match(read("src/app/experience/new/page.tsx"), /writer: user \?\? undefined/);
});

test("Comment fix: detail pages use the author's background but not their post font", () => {
  for (const f of ["src/app/experience/[postId]/page.tsx", "src/app/files/[fileId]/page.tsx"]) {
    assert.doesNotMatch(read(f), /lookBackgroundStyle\(/, f);
    assert.doesNotMatch(read(f), /lookStyle\(/, f);
  }
  for (const lang of ["en", "zh-CN", "zh-TW"]) {
    const d = JSON.parse(read("src/lib/i18n/" + lang + ".json"));
    assert.ok(d["error.creatorCantPost"] && d["error.writeRefused"], lang);
  }
});
