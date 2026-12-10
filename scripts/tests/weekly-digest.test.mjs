import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DIGEST_OPT_IN_DEFAULT, DIGEST_COUNTRIES, canReceiveDigest, cleanDigestCountry, postMatchesCountry,
} from "../../src/lib/digest/config.ts";
import { makeDigestToken, checkDigestToken } from "../../src/lib/digest/token.ts";
import { renderDigest, plainExcerpt } from "../../src/lib/digest/render.ts";
import { buildBrevoPayload } from "../../src/lib/email/brevo-payload.ts";

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const migration = read("supabase/migrations/20261211_30_weekly_digest.sql");
const schema = read("supabase/schema.sql");
const key = Buffer.from("test-key-test-key-test-key-test-key");
const ID = "123e4567-e89b-42d3-a456-426614174000";

// ---- opt-in default ----------------------------------------------------------------------------
test("opt-in default is false, in ONE place, and the database column also defaults to false", () => {
  assert.equal(DIGEST_OPT_IN_DEFAULT, false);
  for (const page of ["src/app/signup/page.tsx", "src/app/policies-update/page.tsx"]) {
    const src = read(page);
    assert.match(src, /useState\(DIGEST_OPT_IN_DEFAULT\)/, `${page} starts the box from the constant`);
    assert.doesNotMatch(src, /setDigest\(true\)|useState\(true\)/);
  }
  assert.match(migration, /digest_opt_in boolean not null default false/);
  assert.match(migration, /digest_parent_off boolean not null default false/);
  // The sign-up trigger: only an explicit "true" is a yes; server-made accounts are never a yes.
  assert.match(migration, /coalesce\(\(new\.raw_user_meta_data ->> 'digest_opt_in'\) = 'true', false\) and not v_server/);
  assert.ok(schema.includes("-- Migration 20261211_30") && schema.includes("digest_opt_in boolean not null default false"));
});

test("the sign-up form sends the box and the optional country, and the country is its own pick (never from the IP)", () => {
  const src = read("src/app/signup/page.tsx");
  assert.match(src, /digest_opt_in: digest, digest_country: digest && digestCountry \? digestCountry : null/);
  const all = ["src/lib/digest/run.ts", "src/app/api/digest/preferences/route.ts", "src/components/ui/DigestOptIn.tsx"].map(read).join("\n");
  assert.doesNotMatch(all, /clientIp|client-ip|geo\/country|countryForIp|x-forwarded-for/i);
});

// ---- country matching (server side) -------------------------------------------------------------
test("country codes are checked against the list, and Buzzora text is matched on the server", () => {
  assert.equal(cleanDigestCountry("CA"), "CA");
  assert.equal(cleanDigestCountry("ZZ"), null);
  assert.equal(cleanDigestCountry("ca"), null);
  assert.equal(cleanDigestCountry(undefined), null);
  assert.ok(DIGEST_COUNTRIES.length >= 10);
  assert.equal(postMatchesCountry("Canada", "CA"), true);
  assert.equal(postMatchesCountry("Ontario", "CA"), true);
  assert.equal(postMatchesCountry("Texas", "US"), true);
  assert.equal(postMatchesCountry("Canada (Ontario)", "CA"), true);
  assert.equal(postMatchesCountry("Texas", "CA"), false);
  assert.equal(postMatchesCountry("United Kingdom", "GB"), true);
  assert.equal(postMatchesCountry("Germany", "DE"), true);
  assert.equal(postMatchesCountry("Australia", "US"), false);
  assert.equal(postMatchesCountry(null, "US"), false);
  assert.equal(postMatchesCountry("Canada", null), false);
});

// ---- tokens ------------------------------------------------------------------------------------
test("unsubscribe tokens: valid, wrong purpose, tampered, wrong key and junk are told apart", () => {
  const u = makeDigestToken(key, "u", ID);
  const p = makeDigestToken(key, "p", ID);
  assert.deepEqual(checkDigestToken(key, u), { purpose: "u", userId: ID });
  assert.deepEqual(checkDigestToken(key, p), { purpose: "p", userId: ID });
  assert.notEqual(u, p);
  // purpose swapped, account swapped, signature changed, other key
  assert.equal(checkDigestToken(key, "p" + u.slice(1)), null);
  assert.equal(checkDigestToken(key, u.replace(ID, "123e4567-e89b-42d3-a456-426614174001")), null);
  assert.equal(checkDigestToken(key, u.slice(0, -2) + (u.endsWith("AA") ? "BB" : "AA")), null);
  assert.equal(checkDigestToken(Buffer.from("another-key-another-key-another-key"), u), null);
  for (const junk of [undefined, null, "", "u", "u.x.y", `u.${ID}`, `x.${ID}.abc`, "a".repeat(500), 42, {}]) assert.equal(checkDigestToken(key, junk), null);
});

test("the unsubscribe route and page only switch OFF, need a valid token, and a GET changes nothing", () => {
  const route = read("src/app/api/digest/unsubscribe/route.ts");
  assert.doesNotMatch(route, /export async function GET/);
  assert.match(route, /checkDigestToken\(/);
  assert.ok(route.indexOf("checkDigestToken(") < route.indexOf("digest_turn_off"));
  assert.match(route, /p_parent: checked\.purpose === "p"/);
  const page = read("src/app/digest/page.tsx");
  assert.doesNotMatch(page, /digest_turn_off|createServiceRoleClient/);
  assert.match(read("src/app/digest/DigestConfirm.tsx"), /method: "POST"/);
});

// ---- the email and what goes to Brevo ------------------------------------------------------------
const table = JSON.parse(readFileSync(new URL("../../src/lib/i18n/en.json", import.meta.url), "utf8"));
const t = (k, params) => (table[k] ?? k).replace(/\{(\w+)\}/g, (w, n) => (params && n in params ? String(params[n]) : w));
const sample = {
  pinned: [{ title: "A pinned post", excerpt: "Some words <b>& more</b>", url: "https://aoe.ai/experience/1" }],
  news: [{ title: "A news item", excerpt: "News words", url: "https://aoe.ai/buzzora/2" }],
};
const links = { unsubscribe: `https://aoe.ai/digest?t=${makeDigestToken(key, "u", ID)}`, parentOff: `https://aoe.ai/digest?t=${makeDigestToken(key, "p", ID)}` };
const FROM = { name: "AOEhub", email: "info@aoe.name", site: "https://aoe.ai" };

test("every email shows AOEhub, info@aoe.name and https://aoe.ai, and has the unsubscribe and parent links", () => {
  for (const lang of ["en", "zh-CN", "zh-TW"]) {
    const tab = JSON.parse(readFileSync(new URL(`../../src/lib/i18n/${lang}.json`, import.meta.url), "utf8"));
    const tt = (k, params) => (tab[k] ?? k).replace(/\{(\w+)\}/g, (w, n) => (params && n in params ? String(params[n]) : w));
    const mail = renderDigest(tt, sample, links, FROM);
    for (const part of [mail.text, mail.html]) {
      assert.ok(part.includes("AOEhub") && part.includes("info@aoe.name") && part.includes("https://aoe.ai"), lang);
      assert.ok(part.includes(links.unsubscribe.replaceAll("&", "&amp;")) || part.includes(links.unsubscribe), lang);
      assert.ok(part.includes(links.parentOff), lang);
    }
    assert.ok(mail.html.includes("&lt;b&gt;&amp; more&lt;/b&gt;"), "post text is escaped");
    assert.ok(!mail.html.includes("<b>&"));
    assert.ok(mail.subject.length > 0 && !mail.subject.includes("digest."));
  }
  assert.equal(plainExcerpt("# Hi **there** [link](http://x.y) " + "z".repeat(300), 50).length, 50);
});

test("the Brevo payload: sender AOEhub / info@aoe.name, one-click headers allowed, and NO country anywhere", () => {
  const mail = renderDigest(t, sample, links, FROM);
  const headers = { "List-Unsubscribe": "<https://aoe.ai/api/digest/unsubscribe?t=x>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" };
  const payload = buildBrevoPayload("info@aoe.name", "member@example.com", { ...mail, headers });
  assert.deepEqual(payload.sender, { name: "AOEhub", email: "info@aoe.name" });
  assert.deepEqual(payload.replyTo, { email: "info@aoe.name" });
  assert.deepEqual(Object.keys(payload).sort(), ["headers", "htmlContent", "replyTo", "sender", "subject", "textContent", "to"]);
  assert.deepEqual(payload.headers, headers);
  const json = JSON.stringify(payload);
  assert.doesNotMatch(json, /country|"tags"|"params"|attributes|contact/i);
  // The sender of the old plain messages is unchanged.
  assert.deepEqual(Object.keys(buildBrevoPayload("info@aoe.name", "a@b.co", { subject: "s", text: "t" })).sort(), ["replyTo", "sender", "subject", "textContent", "to"]);
  // The weekly job never puts a member's country into the message it hands to Brevo.
  const run = read("src/lib/digest/run.ts");
  const call = run.slice(run.indexOf("sendEmailMessage(m.email"), run.indexOf("sendEmailMessage(m.email") + 120);
  assert.match(call, /buildDigestMessage\(m\.user_id, m\.language, content\)/);
  const build = run.slice(run.indexOf("export function buildDigestMessage"), run.indexOf("export interface DigestRunResult"));
  assert.doesNotMatch(build, /country/i);
  assert.match(build, /"List-Unsubscribe-Post": "List-Unsubscribe=One-Click"/);
  assert.doesNotMatch(read("src/lib/email/send.ts"), /country/i);
  // The email text itself names no country: the news heading is the same for everyone.
  assert.doesNotMatch(table["digest.email.newsHeading"], /\{/);
});

// ---- the protected route -------------------------------------------------------------------------
test("the weekly route refuses a missing or wrong secret (real check) and does nothing before it", () => {
  const route = read("src/app/api/cron/weekly-digest/route.ts");
  assert.ok(route.indexOf("isCronRequest(request)") < route.indexOf("runWeeklyDigest("));
  assert.match(route, /status: 401/);
  // server-secrets.ts starts with `import "server-only"` (a Next.js build marker that plain node cannot load): run a copy without that line.
  const dir = mkdtempSync(join(tmpdir(), "digest-secrets-"));
  const copy = join(dir, "server-secrets.ts");
  writeFileSync(copy, read("src/lib/server-secrets.ts").replace('import "server-only";', ""));
  const script = `
    import { isCronRequest } from ${JSON.stringify(copy)};
    const req = (h) => new Request("http://x/api/cron/weekly-digest", { method: "POST", headers: h });
    const out = [];
    delete process.env.CRON_SECRET;
    out.push(isCronRequest(req({ authorization: "Bearer anything" })));   // no secret set: always no
    process.env.CRON_SECRET = "right-secret";
    out.push(isCronRequest(req({})));                                     // missing header
    out.push(isCronRequest(req({ authorization: "Bearer wrong" })));
    out.push(isCronRequest(req({ authorization: "right-secret" })));      // no "Bearer"
    out.push(isCronRequest(req({ authorization: "Bearer right-secret" })));
    console.log(JSON.stringify(out));`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim().split("\n").pop(), "[false,false,false,false,true]");
  // the workflow: weekly timer, no "|| echo", failure fails the job
  const wf = read(".github/workflows/scheduled-jobs.yml");
  const line = wf.split("\n").find((l) => l.includes("/api/cron/weekly-digest"));
  assert.ok(line && !line.includes("||"));
  assert.match(wf, /cron: "41 1 \* \* 1"/);
});

// ---- parent / guardian off ---------------------------------------------------------------------
test("a parent's off is honoured: never listed, never emailed, and the member cannot switch it back on", () => {
  assert.equal(canReceiveDigest({ opt_in: true, parent_off: false }), true);
  assert.equal(canReceiveDigest({ opt_in: true, parent_off: true }), false);
  assert.equal(canReceiveDigest({ opt_in: false, parent_off: false }), false);
  // database: list filter, constraint, the member-facing function refuses, the parent link sets it
  assert.match(migration, /where p\.digest_opt_in and not p\.digest_parent_off and p\.account_status = 'active'/);
  assert.match(migration, /check \(not \(digest_opt_in and digest_parent_off\)\)/);
  assert.match(migration, /if p_opt_in and exists \(select 1 from public\.profiles where id = p_user and digest_parent_off\) then\s+raise exception 'digest_parent_off'/);
  assert.match(migration, /digest_parent_off = digest_parent_off or p_parent/);
  assert.match(read("src/app/api/digest/preferences/route.ts"), /error\.code === "42501"[\s\S]*status: 409/);
  assert.match(read("src/lib/digest/run.ts"), /if \(!canReceiveDigest\(m\)\) continue;/);
});

test("new columns stay private, all four database functions are server-only, and schema.sql mirrors the migration", () => {
  assert.doesNotMatch(migration, /grant (select|update)[^;]*profiles/i);
  for (const fn of ["set_digest_prefs(uuid, boolean, text)", "digest_turn_off(uuid, boolean)", "digest_due_members(integer, uuid[], integer)", "digest_mark_sent(uuid)"]) {
    assert.ok(migration.includes(`revoke execute on function public.${fn} from public, anon, authenticated;`), fn);
    assert.ok(migration.includes(`grant execute on function public.${fn} to service_role;`), fn);
  }
  const body = migration.slice(migration.indexOf("alter default privileges"));
  assert.ok(schema.includes(body.trim()), "schema.sql holds the same SQL as the migration");
  assert.match(migration, /digest_country ~ '\^\[A-Z\]\{2\}\$'/);
});

test("the email boxes are in all three languages", () => {
  for (const lang of ["en", "zh-CN", "zh-TW"]) {
    const tab = JSON.parse(readFileSync(new URL(`../../src/lib/i18n/${lang}.json`, import.meta.url), "utf8"));
    for (const k of ["digest.optIn", "digest.optInParent", "digest.country.label", "digest.email.subject", "digest.unsub.button", "digest.parent.button"]) assert.ok(tab[k], `${lang} ${k}`);
  }
});
