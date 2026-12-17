import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { makeDigestToken, checkDigestToken } from "../../src/lib/digest/token.ts";
import { renderAnswererDigest } from "../../src/lib/digest/answerer-render.ts";

const read = (p) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");
const ID = "123e4567-e89b-42d3-a456-426614174000";
const t = (key, params) => key + (params ? JSON.stringify(params) : "");

test("answerer stop link: purpose 'a' is signed and checked like the weekly links", () => {
  const key = Buffer.from("test-key-test-key-test-key-test-key");
  const a = makeDigestToken(key, "a", ID);
  assert.deepEqual(checkDigestToken(key, a), { purpose: "a", userId: ID });
  assert.equal(checkDigestToken(key, "u" + a.slice(1)), null);
});

test("the daily email lists the questions, escapes HTML and carries the stop link", () => {
  const mail = renderAnswererDigest(t, [{ title: "How <b>do</b> I start?", excerpt: "x & y", url: "https://aoe.name/experience/1" }], "https://aoe.name/digest?t=abc", { name: "AOEhub", email: "info@aoe.name", site: "https://aoe.ai" });
  assert.match(mail.subject, /answererDigest\.subject\{"n":1\}/);
  assert.match(mail.text, /How <b>do<\/b> I start\?/);
  assert.match(mail.html, /How &lt;b&gt;do&lt;\/b&gt; I start\?/);
  assert.match(mail.html, /x &amp; y/);
  assert.match(mail.text, /https:\/\/aoe\.name\/digest\?t=abc/);
});

test("sent only to Answerers, only with new questions, never their own, and run daily", () => {
  const run = read("src/lib/digest/answerer.ts");
  assert.match(run, /if \(mine\.length === 0\) \{ result\.nothingNew\+\+; continue; \}/);
  assert.match(run, /q\.author_id !== m\.user_id/);
  const mig = read("supabase/migrations/20261217_45_answerer_daily_questions_email.sql");
  assert.match(mig, /where r\.role = 'answerer'/);
  assert.match(mig, /e\.category = 'question'/);
  assert.match(mig, /grant execute on function public\.answerer_digest_due\(integer\) to service_role;/);
  assert.doesNotMatch(mig, /to authenticated/);
  assert.match(read(".github/workflows/scheduled-jobs.yml"), /\/api\/cron\/answerer-digest/);
  assert.match(read("src/app/api/cron/answerer-digest/route.ts"), /isCronRequest\(request\)/);
});
