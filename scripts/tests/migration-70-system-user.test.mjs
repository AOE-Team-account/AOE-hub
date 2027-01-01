import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = new URL("../../", import.meta.url);
const src = (f) => fs.readFileSync(new URL(f, root), "utf8");

// ---- Migration 70 ----
const mig = src("supabase/migrations/20261221_70_system_user_signup.sql");
const mig30 = src("supabase/migrations/20261211_30_weekly_digest.sql");
const sysUser = src("src/lib/buzzora/system-user.ts");

test("migration 70: SECURITY DEFINER, empty search_path, execute revoked", () => {
  assert.match(mig, /create or replace function public\.handle_new_user\(\)/);
  assert.match(mig, /security definer\nset search_path = ''/);
  assert.match(mig, /revoke execute on function public\.handle_new_user\(\) from public, anon, authenticated;/);
});

test("migration 70: system account = server mark OR confirmed server-made system email", () => {
  assert.match(mig, /coalesce\(new\.raw_app_meta_data ->> 'aoe_created_by_server', ''\) = 'true'\s*\n\s*or \(coalesce\(new\.email, ''\) ~ '\^aoehub-system-\[a-z0-9\]\{8\}@noreply\\\.aoe\\\.name\$' and new\.email_confirmed_at is not null\)/);
});

test("migration 70: keeps the 13+ age check and the terms check from migration 30", () => {
  for (const line of [
    "v_min integer := private.int_setting('minimum_signup_age', 13, 13, 120);",
    "or v_now < (v_y + v_min) * 12 + v_m then",
    "if (new.raw_user_meta_data ->> 'accepted_terms') is distinct from 'true' then",
    "raise exception 'You must accept the Terms of Use to create an account.'",
    "insert into public.consent_records",
    "digest_notice_seen_at",
  ]) { assert.ok(mig.includes(line), line); assert.ok(mig30.includes(line), "30: " + line); }
  // Only the v_server line (and search_path) differ from migration 30.
  const fn = (s) => { const i = s.indexOf("create or replace function public.handle_new_user"); return s.slice(i, s.indexOf("\n$$;", i) + 4); };
  const body = (s) => fn(s).split("\n").filter((l) => !l.trim().startsWith("-- Migration 70") && !/^\s*or \(coalesce\(new\.email/.test(l) && !l.startsWith("revoke") && l.trim() !== "");
  const a = body(mig30).map((l) => l.replace("set search_path = public", "set search_path = ''")).filter((l) => !l.includes("v_server boolean :="));
  const b = body(mig).filter((l) => !l.includes("v_server boolean :="));
  assert.deepEqual(b.slice(0, a.length), a);
});

test("system-user helper: email format matches the migration regex and is confirmed at creation", () => {
  assert.match(sysUser, /const email = `aoehub-system-\$\{randomBytes\(4\)\.toString\("hex"\)\}@noreply\.aoe\.name`;/);
  assert.match(sysUser, /email_confirm: true,/);
  const re = /^aoehub-system-[a-z0-9]{8}@noreply\.aoe\.name$/;
  assert.ok(re.test("aoehub-system-" + "deadbeef" + "@noreply.aoe.name"));
  assert.ok(!re.test("aoehub-system-DEADBEEF@noreply.aoe.name"));
});

// ---- Buzzora save-error visibility and fallback (real pipi-slack.ts with stubs) ----
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pipi70-"));
fs.writeFileSync(path.join(tmp, "pipi-parse.ts"), src("src/lib/buzzora/pipi-parse.ts"));
fs.writeFileSync(path.join(tmp, "text.ts"), src("src/lib/buzzora/text.ts"));
fs.writeFileSync(path.join(tmp, "stubs.ts"), "export const createServiceRoleClient = () => { throw new Error('not in tests'); };\nexport const hubChat = createServiceRoleClient;\nexport const safeFetchText = createServiceRoleClient;\nexport const ensureSystemUser = async () => 'system';\n");
for (const [file, pairs] of Object.entries({
  "news-cap.ts": [["@/lib/supabase/service", "./stubs.ts"], ["./settings", "./settings.ts"]],
  "settings.ts": [["@/lib/supabase/service", "./stubs.ts"]],
})) {
  let text = src("src/lib/buzzora/" + file).replace('import "server-only";', "");
  for (const [from, to] of pairs) text = text.replace('from "' + from + '"', 'from "' + to + '"');
  fs.writeFileSync(path.join(tmp, file), text);
}
fs.writeFileSync(path.join(tmp, "pipi-slack.ts"), src("src/lib/buzzora/pipi-slack.ts")
  .replace('import "server-only";', "")
  .replace('from "@/lib/supabase/service"', 'from "./stubs.ts"')
  .replace('from "@/lib/ai/server/hub-ai"', 'from "./stubs.ts"')
  .replace('from "./safe-fetch"', 'from "./stubs.ts"')
  .replace('from "./system-user"', 'from "./stubs.ts"')
  .replace('from "./text"', 'from "./text.ts"')
  .replace('from "./pipi-parse"', 'from "./pipi-parse.ts"')
  .replace('from "./news-cap"', 'from "./news-cap.ts"'));
const S = await import(path.join(tmp, "pipi-slack.ts"));

const PIPI = "U0CL0BN0Q8H";
const good = "TITLE: Canada — new home education rules | COUNTRY: Canada | TYPE: Regulation | DATE: 2026-12-16 | LINK: <https://www.example.gov.ca/news/1|example.gov.ca> | SUMMARY: One thing happened. Two more happened. Families should know. It starts in 2027.";

function deps({ insertErr = null, systemThrows = null } = {}) {
  const calls = { inserted: [] };
  return { calls, d: {
    env: { SLACK_BUZZORA_TOKEN: "xoxb-test-not-real" },
    fetchImpl: async () => ({ ok: true, json: async () => ({ ok: true, messages: [{ user: PIPI, text: good }] }) }),
    linkOpens: async () => true,
    existingPosts: async () => [],
    blockedLink: async () => false,
    moderate: async (items) => items.map(() => true),
    dailyCap: async () => ({ cap: 2, count: calls.inserted.length, remaining: Math.max(0, 2 - calls.inserted.length) }),
    insertPost: async (row) => { calls.inserted.push(row); return insertErr; },
    systemUser: async () => { if (systemThrows) throw new Error(systemThrows); return "system"; },
  } };
}
async function run(d) {
  const log = console.log, err = console.error; const errors = [];
  console.log = () => {}; console.error = (...a) => errors.push(a.join(" "));
  try { return { out: await S.collectFromPipi({ dry: false, limit: 3 }, d), errors }; } finally { console.log = log; console.error = err; }
}

test("pipi: AOEhub account cannot be made -> error logged and surfaced, marked systemUserFailed", async () => {
  const { d } = deps({ systemThrows: "Database error creating new user" });
  const { out, errors } = await run(d);
  assert.equal(out.systemUserFailed, true);
  assert.equal(out.counts.posted, 0);
  assert.equal(out.errors.length, 1);
  assert.match(out.errors[0], /Could not make the AOEhub account: Database error creating new user/);
  assert.ok(errors.some((l) => /AOEhub account/.test(l)));
});

test("pipi: every save fails -> error surfaced and falls back to the usual search (used = false)", async () => {
  const { d } = deps({ insertErr: "new row violates row-level security policy" });
  const { out, errors } = await run(d);
  assert.equal(out.used, false);
  assert.equal(out.systemUserFailed, false);
  assert.match(out.errors[0], /Could not save a Pipi post/);
  assert.ok(errors.length >= 1);
});

test("pipi: success -> used, no errors", async () => {
  const { d } = deps();
  const { out } = await run(d);
  assert.equal(out.used, true);
  assert.deepEqual(out.errors, []);
});

test("safeErrorText hides token-looking text", () => {
  assert.doesNotMatch(S.safeErrorText("bad xoxb-123-abc and Bearer zzz"), /xoxb-123|zzz/);
});

test("wiring: collect stops on system-user failure, surfaces errors; route answers 500 when nothing posted", () => {
  const collect = src("src/lib/buzzora/collect.ts");
  assert.match(collect, /if \(pipi\.systemUserFailed\)/);
  assert.match(collect, /try \{\s*\n\s*systemId = await ensureSystemUser\(\);/);
  assert.match(collect, /errors\?: string\[\]/);
  const route = src("src/app/api/cron/buzzora/route.ts");
  assert.match(route, /report\.errors\?\.length && report\.posted\.length === 0/);
  assert.match(route, /status: 500/);
});
