import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const root = new URL("../../", import.meta.url);
const src = (f) => fs.readFileSync(new URL(f, root), "utf8");

const mig = src("supabase/migrations/20261221_71_system_user_allowlist.sql");
const mig70 = src("supabase/migrations/20261221_70_system_user_signup.sql");
const sysUser = src("src/lib/buzzora/system-user.ts");

test("migration 71: ticket table is private, RLS on, nothing granted to public/anon/authenticated", () => {
  assert.match(mig, /create table if not exists private\.pending_system_users \(\s*\n\s*email text primary key,\s*\n\s*expires_at timestamptz not null/);
  assert.match(mig, /alter table private\.pending_system_users enable row level security;/);
  assert.match(mig, /revoke all on table private\.pending_system_users from public, anon, authenticated;/);
});

test("migration 71: authorize_system_user_email is service-role only, checks the email pattern, 2-minute ticket", () => {
  assert.match(mig, /create or replace function public\.authorize_system_user_email\(p_email text\)/);
  assert.match(mig, /security definer\nset search_path = ''/);
  assert.match(mig, /\^aoehub-system-\[a-z0-9\]\{8\}@noreply\\\.aoe\\\.name\$/);
  assert.match(mig, /now\(\) \+ interval '2 minutes'/);
  assert.match(mig, /revoke all on function public\.authorize_system_user_email\(text\) from public, anon, authenticated;/);
  assert.match(mig, /grant execute on function public\.authorize_system_user_email\(text\) to service_role;/);
});

test("migration 71: handle_new_user uses up a valid ticket once; no email_confirmed_at shortcut", () => {
  assert.match(mig, /delete from private\.pending_system_users\s*\n\s*where email = lower\(coalesce\(new\.email, ''\)\)\s*\n\s*and expires_at > now\(\);\s*\n\s*v_is_allowlisted := found;/);
  assert.match(mig, /v_server := v_server or v_is_allowlisted;/);
  assert.match(mig, /coalesce\(new\.raw_app_meta_data ->> 'aoe_created_by_server', ''\) = 'true'/);
  const fn = mig.slice(mig.indexOf("create or replace function public.handle_new_user"));
  assert.doesNotMatch(fn, /email_confirmed_at/);
  assert.match(mig, /revoke execute on function public\.handle_new_user\(\) from public, anon, authenticated;/);
});

test("migration 71: keeps the 13+ age check and the terms check exactly as in migration 70", () => {
  const fn = (s) => { const i = s.indexOf("create or replace function public.handle_new_user"); return s.slice(i, s.indexOf("\n$$;", i) + 4); };
  const strip = (s) => fn(s).split("\n").filter((l) => !/^\s*-- Migration 7[01]/.test(l) && !l.includes("v_server boolean :=") && !l.includes("v_is_allowlisted") && !/email_confirmed_at is not null\);/.test(l) && !/pending_system_users|expires_at > now\(\)|lower\(coalesce\(new\.email|v_server := v_server or|Use up a valid ticket/.test(l) && l.trim() !== "");
  assert.deepEqual(strip(mig), strip(mig70));
  for (const line of [
    "v_min integer := private.int_setting('minimum_signup_age', 13, 13, 120);",
    "or v_now < (v_y + v_min) * 12 + v_m then",
    "if (new.raw_user_meta_data ->> 'accepted_terms') is distinct from 'true' then",
  ]) assert.ok(mig.includes(line), line);
});

test("system-user helper: leaves a ticket right before createUser and surfaces a ticket error", () => {
  const i = sysUser.indexOf('db.rpc("authorize_system_user_email", { p_email: email })');
  const j = sysUser.indexOf("db.auth.admin.createUser(");
  assert.ok(i > 0 && j > i, "authorize call must come before createUser");
  assert.match(sysUser, /if \(ticketError\) throw new Error\("Could not prepare the AOEhub account: " \+ ticketError\.message\);/);
});
