import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DIGEST_OPT_IN_DEFAULT, DIGEST_COUNTRIES, DIGEST_PINNED_MAX, canReceiveDigest, cleanDigestCountry, pickPinnedForMember, postMatchesCountry,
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
test("opt-in default is OFF (unticked opt-in, owner decision 3:23 PM), in ONE place, and the database column also defaults to false", () => {
  assert.equal(DIGEST_OPT_IN_DEFAULT, false);
  for (const page of ["src/app/onboarding/page.tsx", "src/app/policies-update/page.tsx"]) {
    const src = read(page);
    assert.match(src, /useState\(DIGEST_OPT_IN_DEFAULT\)/, `${page} starts the box from the constant`);
    assert.doesNotMatch(src, /setDigest(OptIn)?\(true\)|useState\(true\)/);
  }
  assert.match(migration, /digest_opt_in boolean not null default false/);
  assert.match(migration, /alter column digest_opt_in set default false/);
  assert.doesNotMatch(migration, /digest_opt_in boolean not null default true/);
  assert.match(migration, /digest_parent_off boolean not null default false/);
  // The sign-up trigger: every new account starts OFF, whatever the sign-up metadata says.
  assert.match(migration, /v_digest := false;/);
  assert.doesNotMatch(migration, /v_digest := coalesce/);
  assert.ok(schema.includes("-- Migration 20261211_30") && schema.includes("digest_opt_in boolean not null default false"));
  assert.ok(schema.includes("alter column digest_opt_in set default false") && schema.includes("v_digest := false;"));
});

test("the sign-up form has no weekly email box any more and sends no digest answer", () => {
  const src = read("src/app/signup/page.tsx");
  assert.doesNotMatch(src, /DigestOptIn|digest_opt_in|DIGEST_OPT_IN_DEFAULT/);
  const all = ["src/lib/digest/run.ts", "src/app/api/digest/preferences/route.ts", "src/components/ui/DigestOptIn.tsx"].map(read).join("\n");
  assert.doesNotMatch(all, /clientIp|client-ip|geo\/country|countryForIp|x-forwarded-for/i);
});

test("the unticked opt-in box sits right after the country picker on first sign-in and on /policies-update, with the new label", () => {
  const onboarding = read("src/app/onboarding/page.tsx");
  const update = read("src/app/policies-update/page.tsx");
  const rightAfter = /<DigestCountries [^/]*\/>\s*<DigestOptIn [^/]*labelKey="digest\.optInLabel" \/>/g;
  assert.equal((onboarding.match(rightAfter) ?? []).length, 1, "onboarding: one box, right after the countries");
  assert.equal((onboarding.match(/<DigestOptIn /g) ?? []).length, 1);
  assert.equal((update.match(rightAfter) ?? []).length, 2, "/policies-update: both views (notice only, and with policies)");
  assert.equal((update.match(/<DigestOptIn /g) ?? []).length, 2);
  // Onboarding saves a tick as opt-in; an unticked box never switches anything off.
  assert.match(onboarding, /opt_in: digestOptIn \? true : cur\?\.opt_in === true/);
  // /policies-update shows the saved countries and saves them with the choice only when the member changed something.
  assert.match(update, /setDigestCountries\(Array\.isArray\(d\.countries\)/);
  assert.match(update, /digestTouched\.current \? \{ opt_in: digest, countries: digestCountries, notice_seen: true \}/);
  // Settings keeps its own label and toggle.
  assert.match(read("src/components/ui/DigestSettingsCard.tsx"), /<DigestOptIn checked=\{on\}/);
  assert.doesNotMatch(read("src/components/ui/DigestSettingsCard.tsx"), /digest\.optInLabel/);
  const want = {
    en: "I want weekly emails about the countries I selected and the top pinned AOE Experience Board posts",
    "zh-CN": "我想收到每周邮件，了解我所选国家的动态，以及 AOE 经验分享板的热门置顶帖子",
    "zh-TW": "我想收到每週郵件，瞭解我所選國家的動態，以及 AOE 經驗分享板的熱門置頂貼文",
  };
  for (const [lang, text] of Object.entries(want)) {
    const tab = JSON.parse(readFileSync(new URL(`../../src/lib/i18n/${lang}.json`, import.meta.url), "utf8"));
    assert.equal(tab["digest.optInLabel"], text, lang);
  }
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
  const call = run.slice(run.indexOf("sendEmailMessageDetailed(m.email"), run.indexOf("sendEmailMessageDetailed(m.email") + 120);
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
test("a parent's off is honoured while it lasts: never listed or emailed, and the member can switch it back on in Settings (DG-2)", () => {
  assert.equal(canReceiveDigest({ opt_in: true, parent_off: false }), true);
  assert.equal(canReceiveDigest({ opt_in: true, parent_off: true }), false);
  assert.equal(canReceiveDigest({ opt_in: false, parent_off: false }), false);
  // database: list filter, constraint, the member-facing function refuses, the parent link sets it
  assert.match(migration, /where p\.digest_opt_in and not p\.digest_parent_off and p\.account_status = 'active'/);
  // DG-2: the old "cannot undo" rule is gone; the member's own save clears a parent off.
  assert.doesNotMatch(migration, /add constraint profiles_digest_parent_off_check/);
  assert.doesNotMatch(migration, /raise exception 'digest_parent_off'/);
  const prefs = migration.slice(migration.indexOf("create or replace function public.set_digest_prefs"), migration.indexOf("-- Switch the weekly email off from a signed link"));
  assert.match(prefs, /digest_parent_off = case when p_opt_in then false else digest_parent_off end/);
  assert.doesNotMatch(read("src/app/api/digest/preferences/route.ts"), /status: 409/);
  assert.match(read("src/lib/digest/run.ts"), /if \(!canReceiveDigest\(m\)\) continue;/);
});

test("new columns stay private, all four database functions are server-only, and schema.sql mirrors the migration", () => {
  assert.doesNotMatch(migration, /grant (select|update)[^;]*profiles/i);
  for (const fn of ["set_digest_prefs(uuid, boolean, text[], boolean)", "digest_turn_off(uuid, boolean)", "digest_due_members(integer, uuid[], integer)", "digest_mark_sent(uuid)"]) {
    assert.ok(migration.includes(`revoke execute on function public.${fn} from public, anon, authenticated;`), fn);
    assert.ok(migration.includes(`grant execute on function public.${fn} to service_role;`), fn);
  }
  const body = migration.slice(migration.indexOf("alter default privileges"));
  assert.ok(schema.includes(body.trim()), "schema.sql holds the same SQL as the migration");
  assert.match(migration, /digest_countries text\[\] not null default '\{\}'/);
});

test("the email boxes are in all three languages", () => {
  for (const lang of ["en", "zh-CN", "zh-TW"]) {
    const tab = JSON.parse(readFileSync(new URL(`../../src/lib/i18n/${lang}.json`, import.meta.url), "utf8"));
    for (const k of ["digest.optIn", "digest.optInParent", "digest.country.label", "digest.email.subject", "digest.unsub.button", "digest.parent.button"]) assert.ok(tab[k], `${lang} ${k}`);
  }
});

// ---- follow-up: DG-4, DG-5, DG-6, DG-7, DG-8, notice, multi-country, no ads --------------------------------
test("DG-4: members are claimed before sending, and the mark-sent result is checked", () => {
  const run = read("src/lib/digest/run.ts");
  assert.ok(run.indexOf('rpc("digest_claim"') < run.indexOf("sendEmailMessageDetailed(m.email"));
  assert.match(run, /if \(claim\.data !== true\)/);
  assert.match(run, /const \{ data, error \} = await db\.rpc\("digest_mark_sent"/);
  assert.match(migration, /create or replace function public\.digest_claim/);
  assert.match(migration, /digest_claimed_at < now\(\) - interval '1 hour'/);
});

test("DG-5: one bad address is skipped; the job fails only on systemic failures", async () => {
  const { digestRunFailed } = await import("../../src/lib/digest/outcome.ts");
  const base = { sent: 0, skippedNothingToSend: 0, skippedBadAddress: 0, failed: 0, notMarked: 0, due: 0, dry: false };
  if (digestRunFailed) {
    assert.equal(digestRunFailed({ ...base, sent: 10, skippedBadAddress: 1 }), false);
    assert.equal(digestRunFailed({ ...base, sent: 0, failed: 3 }), true);
    assert.equal(digestRunFailed({ ...base, sent: 5, failed: 1 }), false);
    assert.equal(digestRunFailed({ ...base, sent: 5, notMarked: 1 }), true);
  } else {
    assert.match(read("src/lib/digest/run.ts"), /export function digestRunFailed/);
  }
  const send = read("src/lib/email/send.ts");
  assert.match(send, /res\.status === 400 \? "bad_recipient" : "temporary"/);
});

test("DG-6: a failed daily purge does not skip the later chores, and the job still fails at the end", () => {
  const wf = read(".github/workflows/scheduled-jobs.yml");
  const daily = wf.slice(wf.indexOf("- name: Erase what is 30 days past deletion"), wf.indexOf("- name: Send the weekly"));
  assert.match(daily, /run_chore "purge-trash"/);
  assert.match(daily, /run_chore "purge-blocked-email-records"/);
  for (const later of ["buzzora", "video-picks", "auto-check"]) assert.ok(daily.indexOf(later) > daily.indexOf("purge-blocked-email-records"));
  assert.match(daily, /exit "\$failed"/);
});

test("DG-7: the sign-up answers for the weekly email are removed from the auth sign-up metadata", () => {
  const fn = migration.slice(migration.indexOf("create or replace function public.handle_new_user"), migration.indexOf("revoke execute on function public.handle_new_user"));
  assert.match(fn, /raw_user_meta_data - 'birth_month' - 'birth_year' - 'digest_opt_in'/);
});

test("DG-8: zh-TW weekly email strings use 帳號 and 取消訂閱", () => {
  const tw = JSON.parse(readFileSync(new URL("../../src/lib/i18n/zh-TW.json", import.meta.url), "utf8"));
  for (const [k, v] of Object.entries(tw)) if (k.startsWith("digest.")) assert.ok(!v.includes("賬號") && !v.includes("退訂"), k);
  assert.equal(tw["digest.email.unsubscribe"], "取消訂閱");
});

test("existing members are not emailed before they saw the notice on /policies-update", () => {
  assert.match(migration, /and p\.digest_notice_seen_at is not null/);
  assert.equal((migration.match(/p\.digest_notice_seen_at is not null/g) ?? []).length, 2, "due list and claim");
  assert.match(read("src/components/layout/PolicyGate.tsx"), /notice_seen === false/);
  const page = read("src/app/policies-update/page.tsx");
  assert.match(page, /pending\.length === 0 && noticePending === false/);
  assert.match(page, /digest\.notice\.body/);
});

test("multi-country: the list is cleaned and any chosen country matches", async () => {
  const { cleanDigestCountries, postMatchesAnyCountry } = await import("../../src/lib/digest/config.ts");
  assert.deepEqual(cleanDigestCountries(["CA", "US", "CA"]), ["CA", "US"]);
  assert.deepEqual(cleanDigestCountries([]), []);
  assert.equal(cleanDigestCountries("CA"), null);
  assert.equal(cleanDigestCountries(["ZZ"]), null);
  assert.equal(postMatchesAnyCountry("Texas", ["CA", "US"]), true);
  assert.equal(postMatchesAnyCountry("Ontario", ["US"]), false);
  const prefs = read("src/app/api/digest/preferences/route.ts");
  assert.match(prefs, /cleanDigestCountries/);
  assert.doesNotMatch(prefs, /clientIp|countryForIp/);
});

test("the weekly email has no ads, donate links or selling: only hub posts, unsubscribe, parent stop and aoe.ai", () => {
  const links = { unsubscribe: "https://aoe.ai/digest?t=u.x.y", parentOff: "https://aoe.ai/digest?t=p.x.y" };
  const content = { pinned: [{ title: "Pinned", excerpt: "Words", url: "https://aoe.ai/experience/1" }], news: [{ title: "Law item", excerpt: "Words", url: "https://aoe.ai/buzzora/2" }] };
  for (const lang of ["en", "zh-CN", "zh-TW"]) {
    const tab = JSON.parse(readFileSync(new URL(`../../src/lib/i18n/${lang}.json`, import.meta.url), "utf8"));
    const tt = (k, params) => (tab[k] ?? k).replace(/\{(\w+)\}/g, (w, n) => (params && n in params ? String(params[n]) : w));
    const mail = renderDigest(tt, content, links, FROM);
    const hrefs = [...mail.html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(hrefs.length > 0);
    for (const h of hrefs) assert.ok(/^https:\/\/aoe\.ai(\/|$|\?)/.test(h), `${lang}: ${h}`);
    const urls = [...mail.text.matchAll(/https?:\/\/\S+/g)].map((m) => m[0]);
    for (const u of urls) assert.ok(u.startsWith("https://aoe.ai"), `${lang}: ${u}`);
    assert.doesNotMatch(mail.html + mail.text, /donat|\bbuy\b|\bshop\b|\bsale\b|advert|sponsor|\bads?\b|discount|promo|捐赠|捐贈|购买|購買|广告|廣告/i, lang);
  }
});

test("pinned items a member was already emailed are skipped; the rest keep their order and the cap", () => {
  const items = ["post:a", "file:b", "post:c", "post:d", "file:e"].map((key) => ({ key }));
  assert.deepEqual(pickPinnedForMember(items, new Set()).map((i) => i.key), ["post:a", "file:b", "post:c"]);
  assert.equal(pickPinnedForMember(items, new Set()).length, DIGEST_PINNED_MAX);
  assert.deepEqual(pickPinnedForMember(items, new Set(["post:a", "post:c"])).map((i) => i.key), ["file:b", "post:d", "file:e"]);
  assert.deepEqual(pickPinnedForMember(items, new Set(items.map((i) => i.key))), []);
});

test("pinned-item tracking is service-only and the weekly email stays an unticked opt-in", () => {
  const sql = read("supabase/migrations/20261214_41_digest_pinned_items_sent.sql");
  assert.match(sql, /enable row level security/);
  assert.match(sql, /revoke all on table public\.digest_items_sent from public, anon, authenticated/);
  assert.match(sql, /grant execute on function public\.digest_sent_items\(uuid\) to service_role/);
  assert.doesNotMatch(sql, /grant execute[^;]*to[^;]*(anon|authenticated)/);
  assert.doesNotMatch(sql, /digest_opt_in/);
  assert.equal(DIGEST_OPT_IN_DEFAULT, false);
});
