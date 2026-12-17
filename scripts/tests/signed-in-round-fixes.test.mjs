import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const root = new URL("../../", import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), "utf8");
const { accountHint } = await import(new URL("src/lib/auth/account-hint.ts", root).href);

test("(10) authors can delete their own comments through delete_my_comment, shown only to the author", () => {
  const mig = read("supabase/migrations/20261217_51_comment_delete_reports_messages.sql");
  assert.match(mig, /create or replace function public\.delete_my_comment\(p_id uuid\)/);
  assert.match(mig, /security definer/);
  assert.match(mig, /v_author <> v_uid/);
  assert.match(mig, /deleted_reason = 'author-deleted'/);
  assert.match(mig, /grant execute on function public\.delete_my_comment\(uuid\) to authenticated;/);
  const ui = read("src/components/discussion/Discussion.tsx");
  assert.match(read("src/components/discussion/CommentMenu.tsx"), /const mine = sameId\(user\?\.id, authorId\) \|\| sameId\(sessionId, authorId\);/);
  assert.equal((ui.match(/<CommentMenu /g) ?? []).length, 2); // comments and replies
  assert.match(read("src/components/discussion/CommentMenu.tsx"), /rpc\("delete_my_comment", \{ p_id: commentId \}\)/);
    for (const lang of ["en", "zh-CN", "zh-TW"]) {
    const d = JSON.parse(read(`src/lib/i18n/${lang}.json`));
    assert.ok(d["discussion.deleteConfirm"] && d["discussion.deleteFailed"] && d["common.delete"], lang);
  }
});

test("(8) errors that hint whether an email has an account are recognised; real failures are not", () => {
  for (const m of ["User not found", "Signups not allowed for otp", "Email already confirmed", "User already registered"]) {
    assert.equal(accountHint({ message: m }), true, m);
  }
  assert.equal(accountHint({ message: "x", code: "user_not_found" }), true);
  assert.equal(accountHint({ message: "otp_disabled" }), true);
  for (const m of ["network", "Email rate limit exceeded", "captcha protection: request disallowed", "Database error"]) {
    assert.equal(accountHint({ message: m }), false, m);
  }
  assert.match(read("src/app/forgot-password/page.tsx"), /if \(!accountHint\(err\)\) return setError\(t\("forgot\.notSent"\)\)/);
  assert.match(read("src/app/login/page.tsx"), /limited \|\| !accountHint\(failed\)/);
  // Forgot password still shows the neutral failure for genuine errors (da77569).
  assert.match(read("src/app/forgot-password/page.tsx"), /t\("forgot\.slowDown"\)/);
});

test("(12) reports must point at an existing target; (14) permission is checked before existence", () => {
  const mig = read("supabase/migrations/20261217_51_comment_delete_reports_messages.sql");
  assert.match(mig, /create trigger reports_target_exists\s+before insert on public\.reports/);
  const dismiss = mig.slice(mig.indexOf("function public.dismiss_report"));
  assert.ok(dismiss.indexOf("may not dismiss any kind of report") < dismiss.indexOf("That report does not exist"));
  assert.doesNotMatch(mig, /That item is not removed\./);
  assert.match(mig, /This appeal cannot be sent for that item\./);
});

test("(14) the sender-appeal rate limit uses the trusted client IP helper", () => {
  const route = read("src/app/api/copyright-appeal/route.ts");
  assert.match(route, /const ip = clientIp\(request\) \?\? "unknown";/);
  assert.doesNotMatch(route, /x-forwarded-for/);
});

test("(15) the magic-link template lands on /auth/confirm with a token hash, and confirm accepts magiclink", () => {
  const tpl = read("supabase/email-templates/magic-link.html");
  assert.match(tpl, /\{\{ \.SiteURL \}\}\/auth\/confirm\?token_hash=\{\{ \.TokenHash \}\}&type=magiclink/);
  assert.doesNotMatch(tpl, /ConfirmationURL/);
  assert.match(read("src/app/auth/confirm/route.ts"), /verifyOtp\(\{ type, token_hash: tokenHash \}\)/);
});
