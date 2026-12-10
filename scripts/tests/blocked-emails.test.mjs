import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  EMAIL_BLOCKED_CODE, cleanNote, isEmailBlockedMessage, isPlausibleEmail, normalizeEmail,
} from "../../src/lib/blocked-emails.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const migration = read("supabase/migrations/20261210_29_signup_blocked_emails.sql");
const schema = read("supabase/schema.sql");
const i18n = (l) => JSON.parse(read(`src/lib/i18n/${l}.json`));

test("emails are normalized the same way everywhere: trim + lowercase", () => {
  assert.equal(normalizeEmail("  Bad@Example.COM \n"), "bad@example.com");
  assert.equal(normalizeEmail(undefined), "");
  assert.equal(normalizeEmail(42), "");
  assert.ok(isPlausibleEmail("bad@example.com"));
  for (const bad of ["", "no-at", "a@b", "a b@c.com", "a@@c.com", "a@c..com", `${"x".repeat(250)}@c.com`]) {
    assert.equal(isPlausibleEmail(bad), false, bad);
  }
  assert.equal(cleanNote("  hi  "), "hi");
  assert.equal(cleanNote("   "), null);
  assert.equal(cleanNote(5), null);
  assert.equal(cleanNote("x".repeat(2000)).length, 1000);
  assert.ok(isEmailBlockedMessage(`Database error: ${EMAIL_BLOCKED_CODE}`));
  assert.equal(isEmailBlockedMessage("age_refused"), false);
});

test("migration 29: table with normalized CHECK, RLS on, Creator-only select/insert/delete, no update", () => {
  assert.match(migration, /create table if not exists public\.blocked_emails/);
  assert.match(migration, /email text not null unique/);
  assert.match(migration, /check \(email = lower\(btrim\(email\)\)/);
  assert.match(migration, /added_by uuid references auth\.users/);
  assert.match(migration, /alter table public\.blocked_emails enable row level security/);
  assert.match(migration, /revoke all on public\.blocked_emails from anon, authenticated/);
  assert.match(migration, /grant select, insert, delete on public\.blocked_emails to authenticated/);
  const policies = (migration.match(/create policy[\s\S]*?;/g) ?? []).filter((p) => p.includes("on public.blocked_emails\n") || /on public\.blocked_emails\s/.test(p));
  assert.equal(policies.length, 3);
  for (const p of policies) assert.match(p, /private\.creator_unlocked\(false\)/);
  assert.deepEqual(policies.map((p) => p.match(/for (\w+)/)[1]).sort(), ["delete", "insert", "select"]);
  assert.doesNotMatch(migration, /for update/i);
  assert.doesNotMatch(migration, /grant[^;]*\bupdate\b/i);
});

test("migration 29: BEFORE INSERT trigger on auth.users, security definer, pinned search_path, no public execute", () => {
  assert.match(migration, /create trigger refuse_blocked_signup_email\s+before insert on auth\.users/);
  const fn = migration.match(/create or replace function public\.refuse_blocked_signup_email\(\)[\s\S]*?\$\$;/)[0];
  assert.match(fn, /security definer/);
  assert.match(fn, /set search_path = ''/);
  assert.match(fn, /lower\(btrim\(new\.email\)\)/);
  assert.match(fn, /raise exception 'email_blocked'/);
  assert.match(migration, /revoke execute on function public\.refuse_blocked_signup_email\(\) from public, anon, authenticated/);
  assert.match(migration, /revoke execute on function public\.is_email_blocked\(text\) from public, anon, authenticated/);
  assert.match(migration, /grant execute on function public\.is_email_blocked\(text\) to service_role/);
  assert.equal(EMAIL_BLOCKED_CODE, "email_blocked");
});

test("migration 29: removal record kept one year, Creator-only read, never used to block", () => {
  assert.match(migration, /create table if not exists public\.blocked_emails_removed \(/);
  const tbl = migration.match(/create table if not exists public\.blocked_emails_removed \([\s\S]*?\n\);/)[0];
  for (const col of ["email text not null", "note text", "added_at", "added_by", "removed_at timestamptz not null default now()", "removed_by"]) assert.ok(tbl.includes(col), col);
  assert.match(migration, /alter table public\.blocked_emails_removed enable row level security/);
  assert.match(migration, /revoke all on public\.blocked_emails_removed from anon, authenticated/);
  assert.match(migration, /grant select on public\.blocked_emails_removed to authenticated/);
  const pol = (migration.match(/create policy[\s\S]*?;/g) ?? []).filter((p) => p.includes("on public.blocked_emails_removed"));
  assert.equal(pol.length, 1);
  assert.match(pol[0], /for select/);
  assert.match(pol[0], /private\.creator_unlocked\(false\)/);
  assert.match(migration, /create trigger record_blocked_email_removal\s+after delete on public\.blocked_emails/);
  const fn = migration.match(/create or replace function public\.record_blocked_email_removal\(\)[\s\S]*?\$\$;/)[0];
  assert.match(fn, /security definer/);
  assert.match(fn, /set search_path = ''/);
  assert.match(fn, /insert into public\.blocked_emails_removed/);
  assert.match(migration, /revoke execute on function public\.record_blocked_email_removal\(\) from public, anon, authenticated/);
  const purge = migration.match(/create or replace function public\.purge_blocked_emails_removed\(\)[\s\S]*?\$\$;/)[0];
  assert.match(purge, /interval '1 year'/);
  assert.match(migration, /revoke execute on function public\.purge_blocked_emails_removed\(\) from public, anon, authenticated/);
  assert.doesNotMatch(migration, /cron\.schedule/);
  // the block checks never read the removal record
  const signupTrigger = migration.match(/create or replace function public\.refuse_blocked_signup_email\(\)[\s\S]*?\$\$;/)[0];
  const helper = migration.match(/create or replace function public\.is_email_blocked\(p_email text\)[\s\S]*?\$\$;/)[0];
  for (const x of [signupTrigger, helper]) assert.ok(!x.includes("blocked_emails_removed"));
  for (const f of ["src/app/api/signup/email-check/route.ts", "src/app/api/auth-hooks/before-user-created/route.ts", "src/lib/blocked-emails.ts"]) {
    assert.ok(!read(f).includes("blocked_emails_removed"), f);
  }
  assert.ok(schema.includes("create trigger record_blocked_email_removal"));
});

test("zh-CN and zh-TW UI use the policy's name for the list (封禁名单 / 封禁名單)", () => {
  const cn = i18n("zh-CN"), tw = i18n("zh-TW");
  for (const [k, v] of Object.entries(cn)) if (k.startsWith("creator.block.") || k.startsWith("signup.emailBlocked")) assert.ok(!/黑名单|拉黑|误会/.test(v), k);
  for (const [k, v] of Object.entries(tw)) if (k.startsWith("creator.block.") || k.startsWith("signup.emailBlocked")) assert.ok(!/黑名單|誤會/.test(v), k);
  assert.ok(cn["creator.block.title"].includes("封禁名单"));
  assert.ok(tw["creator.block.title"].includes("封禁名單"));
  assert.ok(cn["signup.emailBlocked"].includes("如您认为这是误加"));
  assert.ok(tw["signup.emailBlocked"].includes("如您認為這是誤加"));
});

test("schema.sql mirrors migration 29", () => {
  for (const piece of ["create table if not exists public.blocked_emails", "create trigger refuse_blocked_signup_email",
    "create or replace function public.is_email_blocked", "alter table public.blocked_emails enable row level security"]) {
    assert.ok(schema.includes(piece), piece);
  }
});

test("sign-up refuses a blocked email: pre-check route, hook, and page message", () => {
  const check = read("src/app/api/signup/email-check/route.ts");
  assert.match(check, /createServiceRoleClient/);
  assert.match(check, /rpc\("is_email_blocked"/);
  const hook = read("src/app/api/auth-hooks/before-user-created/route.ts");
  assert.match(hook, /rpc\("is_email_blocked"/);
  assert.match(hook, /message: EMAIL_BLOCKED_CODE/);
  assert.match(hook, /status: 403/);
  const page = read("src/app/signup/page.tsx");
  assert.match(page, /\/api\/signup\/email-check/);
  assert.ok(page.indexOf("emailIsBlocked(email)") < page.indexOf("supabase.auth.signUp"), "pre-check runs before signUp");
  assert.match(page, /isEmailBlockedMessage\(signUpError\.message\)/);
  assert.match(page, /signup\.emailBlocked/);
});

test("Creator-only: every block-list handler re-checks the Creator on the server", () => {
  const route = read("src/app/api/creator/blocked-emails/route.ts");
  for (const verb of ["GET", "POST", "DELETE"]) {
    const body = route.split(new RegExp(`export async function ${verb}\\(`))[1].split(/export async function /)[0];
    assert.match(body, /await requireCreator\(\)/, verb);
    assert.ok(body.indexOf("requireCreator") < body.indexOf("blocked_emails"), `${verb} checks before touching the table`);
  }
  assert.match(route, /normalizeEmail/);
  assert.match(route, /isPlausibleEmail/);
  assert.doesNotMatch(route, /createServiceRoleClient/, "uses the caller's session so RLS applies too");
  const guard = read("src/lib/ai/server/creator-guard.ts");
  assert.match(guard, /is_creator/);
  assert.match(guard, /unlocked/);
  // the close-account option is inside the already Creator-checked route and only after a successful close
  const strikes = read("src/app/api/moderation/copyright-strikes/route.ts");
  assert.ok(strikes.indexOf("can_manage_copyright_strikes") < strikes.indexOf("block_email === true"));
  assert.ok(strikes.indexOf("if (result.error)") < strikes.indexOf('from("blocked_emails")'));
});

test("Creator panel shows the card and the close-account checkbox", () => {
  assert.match(read("src/app/creator/CreatorClient.tsx"), /<BlockedEmailsCard \/>/);
  assert.match(read("src/app/creator/CopyrightStrikesCard.tsx"), /creator\.strikes\.alsoBlockEmail/);
});

test("all UI text exists in en, zh-CN and zh-TW, and the polite message is right", () => {
  const keys = Object.keys(i18n("en")).filter((k) => k.startsWith("creator.block.") || k === "signup.emailBlocked"
    || k === "creator.strikes.alsoBlockEmail" || k === "creator.strikes.blockFailed");
  assert.ok(keys.length >= 18);
  const sources = ["en", "zh-CN", "zh-TW"].map(i18n);
  for (const k of keys) for (const s of sources) assert.ok(typeof s[k] === "string" && s[k].length > 0, k);
  for (const s of sources) assert.ok(s["signup.emailBlocked"].includes("info@aoe.name"));
  assert.equal(sources[0]["signup.emailBlocked"],
    "Sorry, this email can't be used to sign up. If you think this is a mistake, please write to info@aoe.name.");
  for (const s of sources) assert.deepEqual(Object.keys(s).length, Object.keys(sources[0]).length);
  // placeholders match across languages
  for (const k of keys) {
    const ph = (v) => (v.match(/\{\w+\}/g) ?? []).sort().join();
    assert.equal(ph(sources[1][k]), ph(sources[0][k]), k);
    assert.equal(ph(sources[2][k]), ph(sources[0][k]), k);
  }
});
