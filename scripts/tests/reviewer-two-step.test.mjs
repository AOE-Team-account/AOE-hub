// Migration 31: report_to_creator, warning_summaries and decide_appeal require two-step
// sign-in (staff) / an unlocked Creator panel, like private.reviewer_can.
// Static test (a throwaway PostgreSQL is not available on every machine; the
// database check in .github/workflows/db-checks.yml runs the migration for real).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const read = (f) => fs.readFileSync(root + "/" + f, "utf8");
const migration = read("supabase/migrations/20261213_31_reviewer_functions_require_two_step.sql");
const schema = read("supabase/schema.sql");
const NAMES = ["public.report_to_creator", "public.warning_summaries", "public.decide_appeal"];

function fn(text, name) {
  const start = text.indexOf("create or replace function " + name + "(");
  assert.ok(start >= 0, name + " is defined");
  return text.slice(start, text.indexOf("\n$$;\n", start) + 5);
}
// The version before migration 31: the old schema (de8ac89, the same one db-checks.yml builds
// first). The three functions were not changed by any later migration. Skipped in a shallow clone.
const before = (() => {
  try {
    return execFileSync("git", ["show", "de8ac89:supabase/schema.sql"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
})();

test("all three functions contain the two-step check, in the migration and in schema.sql", () => {
  for (const name of NAMES) {
    for (const [where, text] of [["migration", migration], ["schema.sql", schema]]) {
      const body = fn(text, name);
      assert.match(body, /private\.setting_true\('require_2fa_staff'\) and not private\.is_aal2\(\)/, name + " in " + where);
      assert.match(body, /raise exception 'Finish two-step sign-in first\.'/, name + " in " + where);
    }
  }
  for (const name of ["public.warning_summaries", "public.decide_appeal"]) {
    assert.match(fn(migration, name), /private\.creator_unlocked\(false\)/, name + " needs an unlocked Creator");
  }
});

test("the check comes after the reviewer check and before any data is read or changed", () => {
  const rc = fn(migration, "public.report_to_creator");
  assert.ok(rc.indexOf("is_aal2") > rc.indexOf("Only a Watcher or Deacon") && rc.indexOf("is_aal2") < rc.indexOf("select red into"));
  const ws = fn(migration, "public.warning_summaries");
  assert.ok(ws.indexOf("is_aal2") > ws.indexOf("Reviewers only.") && ws.indexOf("is_aal2") < ws.indexOf("return query"));
  const da = fn(migration, "public.decide_appeal");
  assert.ok(da.indexOf("is_aal2") > da.indexOf("'Not allowed.'") && da.indexOf("is_aal2") < da.indexOf("select * into v_a"));
});

test("signatures and security settings are unchanged, and the rest of each body is unchanged", { skip: before === null }, () => {
  for (const name of NAMES) {
    const old = fn(before, name);
    const now = fn(migration, name);
    // Removing the added comment + if-block gives back the old function exactly.
    const stripped = now.replace(/  -- Two-step sign-in for staff[^\n]*\n  if [\s\S]*?\n  end if;\n/, "");
    assert.equal(stripped, old, name + " differs from the previous version by more than the check");
    assert.equal(now.slice(0, now.indexOf("as $$")), old.slice(0, old.indexOf("as $$")), name + " header (signature, security, search_path)");
  }
});

test("schema.sql has the same three functions as the migration, and the migration is safe to run twice", () => {
  for (const name of NAMES) assert.equal(fn(schema, name), fn(migration, name), name);
  assert.equal((migration.match(/create or replace function/g) ?? []).length, 3);
  assert.ok(!/\b(drop|alter|delete|truncate|insert)\b/i.test(migration.replace(/--[^\n]*/g, "").replace(/\$\$[\s\S]*?\$\$/g, "")), "only create or replace");
});

test("require_2fa_staff stays on by default (this migration does not change it)", () => {
  assert.ok(!migration.includes("hub_settings"));
  assert.match(schema, /values \('require_2fa_staff', 'true'::jsonb\)/);
});
