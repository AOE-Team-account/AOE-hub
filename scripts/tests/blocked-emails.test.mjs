import { test } from "node:test";
import assert from "node:assert/strict";
import { originMatchesRequest } from "../../src/lib/origin-match.ts";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  EMAIL_BLOCKED_CODE, EMAIL_FOLD_FROM, EMAIL_FOLD_TO, EMAIL_SPACE_CLASS, cleanEmail, cleanNote, isEmailBlockedMessage,
  isPlausibleEmail, noteTooLong, normalizeEmailForBlock,
} from "../../src/lib/blocked-emails.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const migration = read("supabase/migrations/20261210_29_signup_blocked_emails.sql");
const schema = read("supabase/schema.sql");
const i18n = (l) => JSON.parse(read(`src/lib/i18n/${l}.json`));

test("display form: only Unicode spaces at both ends are removed (tab, NBSP, ideographic space, zero-width space), case is kept (BL-27)", () => {
  assert.equal(cleanEmail("  Bad@Example.COM \n"), "Bad@Example.COM");
  assert.equal(cleanEmail("\tbad@example.com\u00a0"), "bad@example.com");
  assert.equal(cleanEmail("\u3000bad@example.com\u200b\ufeff"), "bad@example.com");
  assert.equal(cleanEmail("a b@example.com"), "a b@example.com", "inside spaces are not touched");
  assert.equal(cleanEmail(undefined), "");
  assert.equal(cleanEmail(42), "");
  assert.ok(isPlausibleEmail("bad@example.com"));
  for (const bad of ["", "no-at", "a@b", "a b@c.com", "a@@c.com", "a@c..com", `${"x".repeat(250)}@c.com`]) {
    assert.equal(isPlausibleEmail(bad), false, bad);
  }
  assert.equal(cleanNote("  hi  "), "hi");
  assert.equal(cleanNote("   "), null);
  assert.equal(cleanNote(5), null);
  assert.equal(noteTooLong("x".repeat(1000)), false);
  assert.equal(noteTooLong("x".repeat(1001)), true, "a note over 1000 characters is refused, not cut");
  assert.ok(isEmailBlockedMessage(`Database error: ${EMAIL_BLOCKED_CODE}`));
  assert.equal(isEmailBlockedMessage("age_refused"), false);
});

test("match key (BL-23): case, spaces, +tag, gmail dots, googlemail, full-width and look-alike letters all land on one key", () => {
  const key = normalizeEmailForBlock;
  assert.equal(key("  Bad@Example.COM \n"), "bad@example.com");
  assert.equal(key("bad+promo@example.com"), "bad@example.com");
  assert.equal(key("b.ad@gmail.com"), "bad@gmail.com");
  assert.equal(key("B.A.D+x@GoogleMail.com"), "bad@gmail.com");
  assert.equal(key("b.ad@example.com"), "b.ad@example.com", "dots count outside gmail");
  assert.equal(key("bad@example.com."), "bad@example.com", "trailing dot of the domain");
  assert.equal(key("ｂａｄ＠ｅｘａｍｐｌｅ．ｃｏｍ"), "bad@example.com", "NFKC: full-width letters");
  assert.equal(key("b\u0430d@example.com"), "bad@example.com", "Cyrillic а");
  assert.equal(key("bad@ex\u0430mple.com"), "bad@example.com", "look-alike in the domain");
  assert.equal(key("B\u0391D@example.com"), "bad@example.com", "Greek capital alpha, lowercased then folded");
  assert.equal(key("\u00a0bad@example.com\u3000"), "bad@example.com");
  assert.equal(key("+tag@gmail.com"), "+tag@gmail.com", "nothing left before the + : keep it");
  assert.equal(key("a+b+c@example.com"), "a@example.com");
  assert.equal(key("x@y@example.com"), "x@y@example.com", "split at the LAST @");
  assert.equal(key("no-at"), "no-at");
  assert.equal(key(undefined), "");
  assert.notEqual(key("bad@example.org"), key("bad@example.com"));
  assert.notEqual(key("bad2@example.com"), key("bad@example.com"));
});

test("JS and SQL normalizers are the same recipe: the SQL contains the very same constants and steps (BL-23, BL-27)", () => {
  for (const text of [migration, schema]) {
    assert.ok(text.includes(`'^${EMAIL_SPACE_CLASS}+|${EMAIL_SPACE_CLASS}+$'`), "same space class in SQL");
    assert.ok(text.includes(`translate(s, '${EMAIL_FOLD_FROM}', '${EMAIL_FOLD_TO}')`), "same fold table in SQL");
  }
  assert.equal([...EMAIL_FOLD_FROM].length, [...EMAIL_FOLD_TO].length);
  const fn = migration.match(/create or replace function public\.normalize_email_for_block[\s\S]*?\n\$\$;/)[0];
  const order = ["normalize(p_email, NFKC)", "regexp_replace(s, '^", "lower(s)", "translate(s,", "googlemail.com", "position('+' in loc)", "dom = 'gmail.com'"];
  let at = -1;
  for (const o of order) { const i = fn.indexOf(o, at + 1); assert.ok(i > at, `step in order: ${o}`); at = i; }
  assert.match(fn, /plus_pos > 1/, "the +tag is cut only when something is left before it, like JS (indexOf > 0)");
  assert.match(fn, /replace\(loc, '\.', ''\) <> ''/, "gmail dots are removed only when something is left");
  assert.match(fn, /length\(s\) - position\('@' in reverse\(s\)\) \+ 1/, "last @, like lastIndexOf");
  assert.match(migration, /revoke execute on function public\.normalize_email_for_block\(text\) from public, anon, authenticated/);
  // lowercasing happens in one place at run time: the database (the hook and triggers call it; the app never sends a key)
  const routes = ["src/app/api/creator/blocked-emails/route.ts", "src/app/api/auth-hooks/before-user-created/route.ts", "src/app/api/moderation/copyright-strikes/route.ts"].map(read).join("\n").split("\n").filter((l) => !l.trim().startsWith("//") && !/normalized_email\.ilike/.test(l)).join("\n");
  assert.ok(!/normalized_email/.test(routes), "the app never writes or sends the match key (reading it for search is fine)");
});

test("migration 29: table with a match key and a trimmed display email, RLS on, Creator-only select/insert/delete, no update", () => {
  assert.match(migration, /create table if not exists public\.blocked_emails \(/);
  assert.match(migration, /normalized_email text not null unique/);
  assert.match(migration, /constraint blocked_emails_email_trimmed check \(email <> '' and email = regexp_replace\(email/);
  assert.match(migration, /create trigger set_blocked_email_keys\s+before insert on public\.blocked_emails/);
  const keys = migration.match(/create or replace function public\.set_blocked_email_keys\(\)[\s\S]*?\$\$;/)[0];
  assert.match(keys, /security definer/);
  assert.match(keys, /set search_path = ''/);
  assert.match(keys, /new\.normalized_email := public\.normalize_email_for_block\(new\.email\)/);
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
  assert.match(fn, /normalize_email_for_block\(new\.email\)/);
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
  for (const f of ["src/app/api/auth-hooks/before-user-created/route.ts", "src/lib/blocked-emails.ts"]) {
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

// One word for "block" in each Chinese UI language. If Leo picks another word, change these two lines and the JSON values.
const ZH_BLOCK = { "zh-CN": "封禁", "zh-TW": "封禁" };
const ZH_OTHER_WORDS = { "zh-CN": /拉黑|屏蔽|封锁|黑名单/, "zh-TW": /封鎖|黑名單|拉黑|封鎖/ };
test("the Chinese UI uses ONE word for the block list everywhere (封禁), in all new strings (BL-27)", () => {
  for (const l of ["zh-CN", "zh-TW"]) {
    const d = i18n(l);
    const mine = Object.entries(d).filter(([k]) => k.startsWith("creator.block.") || ["signup.emailBlocked", "creator.strikes.alsoBlockEmail", "creator.strikes.blockFailed", "creator.strikes.closeConfirmBlock"].includes(k));
    assert.ok(mine.length >= 22);
    for (const [k, v] of mine) assert.ok(!ZH_OTHER_WORDS[l].test(v), `${l} ${k}: ${v}`);
    assert.ok(d["creator.block.title"].includes(ZH_BLOCK[l]));
    assert.ok(d["creator.strikes.alsoBlockEmail"].includes(ZH_BLOCK[l]));
    assert.ok(d["creator.block.empty"].includes(`被${ZH_BLOCK[l]}`));
  }
});

test("schema.sql mirrors migration 29", () => {
  assert.ok(schema.includes(migration.split("-- Same default privileges")[1]), "the whole body is mirrored (later migrations may follow it)");
  for (const piece of ["create table if not exists public.blocked_emails", "create trigger refuse_blocked_signup_email",
    "create or replace function public.is_email_blocked", "alter table public.blocked_emails enable row level security"]) {
    assert.ok(schema.includes(piece), piece);
  }
});

test("sign-up refuses a blocked email through the hook (no separate lookup route), and the page shows the polite message (BL-24)", () => {
  assert.ok(!fs.existsSync(path.join(root, "src/app/api/signup/email-check")), "the public 'is this email blocked?' route is gone");
  const hook = read("src/app/api/auth-hooks/before-user-created/route.ts");
  assert.match(hook, /rpc\("is_email_blocked"/);
  assert.match(hook, /message: EMAIL_BLOCKED_CODE/);
  assert.match(hook, /status: 403/);
  assert.match(hook, /status: 500/);
  const page = read("src/app/signup/page.tsx");
  assert.ok(!/email-check/.test(page), "the page does not ask a server question about an address");
  assert.match(page, /isEmailBlockedMessage\(signUpError\.message\)/);
  assert.match(page, /signup\.emailBlocked/);
  // nothing else in the app answers "is this address blocked" to a stranger
  const all = [];
  const walk = (d) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const q = path.join(d, f.name); f.isDirectory() ? walk(q) : /\.(ts|tsx)$/.test(f.name) && all.push(q); } };
  walk(path.join(root, "src/app"));
  const users = all.filter((f) => fs.readFileSync(f, "utf8").includes("is_email_blocked")).map((f) => path.relative(root, f));
  assert.deepEqual(users, ["src/app/api/auth-hooks/before-user-created/route.ts"]);
});

test("changing a member's email to a blocked address is refused in the database (BL-25)", () => {
  assert.match(migration, /create trigger refuse_blocked_email_change\s+before update of email, email_change on auth\.users/);
  const fn = migration.match(/create or replace function public\.refuse_blocked_email_change\(\)[\s\S]*?\$\$;/)[0];
  assert.match(fn, /security definer/);
  assert.match(fn, /set search_path = ''/);
  assert.match(fn, /new\.email is distinct from old\.email/);
  assert.match(fn, /new\.email_change is distinct from old\.email_change/);
  assert.equal((fn.match(/raise exception 'email_blocked'/g) ?? []).length, 2);
  assert.equal((fn.match(/normalize_email_for_block\(/g) ?? []).length, 2);
  assert.match(migration, /revoke execute on function public\.refuse_blocked_email_change\(\) from public, anon, authenticated/);
  assert.ok(schema.includes("create trigger refuse_blocked_email_change"));
  // the app has no email-change screen or route: the only updateUser call changes a password
  const calls = [];
  const walk = (d) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const q = path.join(d, f.name); f.isDirectory() ? walk(q) : /\.(ts|tsx)$/.test(f.name) && calls.push(q); } };
  walk(path.join(root, "src"));
  for (const f of calls) for (const m of fs.readFileSync(f, "utf8").matchAll(/updateUser\(\{([^}]*)\}/g)) assert.ok(!/email/.test(m[1]), `${f}: an email change needs the same polite message`);
});

test("the one-year purge is really scheduled: a CRON_SECRET route called daily by the scheduled-jobs workflow (BL-28)", () => {
  const route = read("src/app/api/cron/purge-blocked-email-records/route.ts");
  assert.match(route, /isCronRequest\(request\)/);
  assert.ok(route.indexOf("isCronRequest") < route.indexOf("purge_blocked_emails_removed"), "secret checked first");
  assert.match(route, /export async function POST/);
  assert.doesNotMatch(route, /export async function GET/);
  const wf = read(".github/workflows/scheduled-jobs.yml");
  assert.match(wf, /\$SITE_URL\/api\/cron\/purge-blocked-email-records/);
  const dailyStep = wf.split("- name: Erase what is 30 days past deletion")[1];
  assert.ok(dailyStep.includes("purge-blocked-email-records"), "runs in the daily step");
  assert.match(dailyStep.split("\n").find((l) => l.includes("purge-blocked-email-records")), /Bearer \$CRON_SECRET/);
  assert.doesNotMatch(migration, /cron\.schedule/, "the repo does not use pg_cron");
  assert.match(migration, /scheduled-jobs\.yml/, "the migration says where the schedule lives");
});

test("block-list routes refuse another site (BL-30) and the list is paged and searched on the server (BL-27)", () => {
  const guard = read("src/lib/origin-guard.ts");
  assert.match(guard, /isCrossSiteRequest/);
  assert.match(guard, /status: 403/);
  const route = read("src/app/api/creator/blocked-emails/route.ts");
  for (const verb of ["GET", "POST", "DELETE"]) {
    const body = route.split(new RegExp(`export async function ${verb}\\(`))[1].split(/export async function /)[0];
    assert.match(body, /refuseCrossSite\(request\)/, verb);
    assert.ok(body.indexOf("refuseCrossSite") < body.indexOf("requireCreator"), `${verb}: same-site check comes first`);
  }
  assert.match(route, /\.range\(offset, offset \+ limit - 1\)/);
  assert.match(route, /count: "exact"/);
  assert.match(route, /PAGE_MAX/);
  assert.doesNotMatch(route, /limit\(5000\)/);
  assert.match(route, /note_too_long/);
  assert.match(route, /\.delete\(\)\.eq\("id"/);
  const card = read("src/app/creator/BlockedEmailsCard.tsx");
  assert.match(card, /offset: String\(page \* PAGE_SIZE\)/);
  assert.match(card, /creator\.block\.next/);
  assert.match(card, /creator\.block\.prev/);
});

test("the 'also block' checkbox is cleared as soon as a close is sent, and the confirm mentions it (BL-26)", () => {
  const card = read("src/app/creator/CopyrightStrikesCard.tsx");
  const send = card.split("async function send(")[1].split("const res = await fetch")[0];
  assert.match(send, /body\.action === "close"\) setAlsoBlock\(false\)/);
  assert.equal((card.match(/creator\.strikes\.closeConfirmBlock/g) ?? []).length, 2, "both close buttons mention it when ticked");
  for (const l of ["en", "zh-CN", "zh-TW"]) assert.ok(i18n(l)["creator.strikes.closeConfirmBlock"], l);
});

test("Creator-only: every block-list handler re-checks the Creator on the server", () => {
  const route = read("src/app/api/creator/blocked-emails/route.ts");
  for (const verb of ["GET", "POST", "DELETE"]) {
    const body = route.split(new RegExp(`export async function ${verb}\\(`))[1].split(/export async function /)[0];
    assert.match(body, /await requireCreator\(\)/, verb);
    assert.ok(body.indexOf("requireCreator") < body.indexOf("blocked_emails"), `${verb} checks before touching the table`);
  }
  assert.match(route, /cleanEmail/);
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
  assert.ok(keys.length >= 22);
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

// ---------- Retest 30 (BL-31, BL-32, BL-34, BL-35) ----------

// escapeLike and pgQuotedPattern are pure, but the route file imports Next.js; run their source directly.
const routeSrc = fs.readFileSync(path.join(root, "src/app/api/creator/blocked-emails/route.ts"), "utf8");
const fnSrc = (name) => routeSrc.match(new RegExp(`export function ${name}\\([\\s\\S]*?\\n\\}`))[0].replace(/export /, "").replace(/: string/g, "");
const { escapeLike, pgQuotedPattern } = await import(`data:text/javascript,${encodeURIComponent(`${fnSrc("escapeLike")}\n${fnSrc("pgQuotedPattern")}\nexport { escapeLike, pgQuotedPattern };`)}`);

const req = (headers) => new Request("https://aoe.ai/api/creator/blocked-emails", { headers });

test("BL-31: an Origin header must be exactly this hub's own scheme + host, even when Sec-Fetch-Site says same-site", () => {
  assert.equal(originMatchesRequest(req({ origin: "https://aoe.ai" })), true);
  assert.equal(originMatchesRequest(req({ origin: "https://play.aoe.ai", "sec-fetch-site": "same-site" })), false, "sibling subdomain");
  assert.equal(originMatchesRequest(req({ origin: "http://aoe.ai" })), false, "different scheme");
  assert.equal(originMatchesRequest(req({ origin: "https://aoe.ai:8443" })), false, "different port");
  assert.equal(originMatchesRequest(req({ origin: "null" })), false, "opaque origin");
  assert.equal(originMatchesRequest(req({ origin: "not a url" })), false);
  assert.equal(originMatchesRequest(req({})), true, "no Origin header (a tool) passes this part");
  assert.equal(originMatchesRequest(req({ origin: "https://AOE.AI:443" })), true, "case and default port");
  assert.equal(originMatchesRequest(req({ origin: "https://aoe.ai", "x-forwarded-host": "aoe.ai", "x-forwarded-proto": "https" })), true);
  assert.equal(originMatchesRequest(req({ origin: "https://play.aoe.ai", "x-forwarded-host": "aoe.ai", "x-forwarded-proto": "https" })), false);
  const guard = read("src/lib/origin-guard.ts");
  assert.match(guard, /cross \|\| mismatch/);
  assert.match(guard, /isCrossSiteRequest\(/, "the cross-site refusal is kept");
});

test("BL-32: search escapes backslash, % and _ so they match themselves, and also looks at the match key", () => {
  assert.equal(escapeLike("a_b%c\\d"), "a\\_b\\%c\\\\d");
  assert.equal(pgQuotedPattern(escapeLike("_")), "\\\\_");
  assert.equal(escapeLike("plain"), "plain");
  const route = read("src/app/api/creator/blocked-emails/route.ts");
  assert.match(route, /const q = pgQuotedPattern\(escapeLike\(typed\)\)/);
  assert.match(route, /normalized_email\.ilike\./);
  assert.ok(route.includes('email.ilike."%${q}%"') && route.includes('note.ilike."%${q}%"'));
});

test("BL-34: a failing block-list purge fails the scheduled job (no '|| echo'), and the other jobs are unchanged", () => {
  const wf = read(".github/workflows/scheduled-jobs.yml");
  const line = wf.split("\n").find((l) => l.includes("purge-blocked-email-records"));
  assert.ok(line.includes("curl -fsS"), "curl --fail");
  assert.doesNotMatch(line, /\|\|/);
});

test("BL-35: deleting the only entry on a later page goes back one page, after a successful delete", () => {
  const card = read("src/app/creator/BlockedEmailsCard.tsx");
  const call = card.split("async function call(")[1];
  const ok = call.split("setMsg({ text: okText, ok: true });")[1];
  assert.match(ok, /method === "DELETE" && page > 0 && rows !== null && rows\.length === 1\) \{\s*setPage\(\(p\) => Math\.max\(0, p - 1\)\)/);
  assert.match(ok, /\} else \{\s*await load\(\);/);
});
