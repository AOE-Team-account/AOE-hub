import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const root = new URL("../../", import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), "utf8");
const name = "20270101_74_unsuspend_clears_restrictions.sql";
const sql = read("supabase/migrations/" + name);
const body = sql.replace(/--.*$/gm, "");

// Full behavior is checked on a throwaway Postgres by scripts/tests/local-db/moderation-unsuspend-history.sql.
test("unsuspending ends active restrictions and records a history entry", () => {
  assert.match(body, /when \(old\.account_status = 'suspended' and new\.account_status = 'active'\)/);
  assert.match(body, /update public\.restrictions\s+set ends_at = now\(\),\s+lifted_at = now\(\),\s+lifted_reason = 'restriction cleared on unsuspend'/);
  assert.match(body, /lifted_at is null and ends_at > now\(\)/);
  assert.match(body, /private\.log_activity/);
  assert.match(body, /'restriction-cleared'/);
  assert.match(body, /'original_ends_at', r\.ends_at/);
});

test("unsuspending keeps the moderation record and warning counts", () => {
  assert.doesNotMatch(body, /\b(delete|truncate)\b/i);
  assert.doesNotMatch(body, /public\.warnings|warning_counts|copyright_strikes/i);
  assert.equal((body.match(/\bupdate\s+public\./gi) ?? []).length, 1);
  assert.match(body, /revoke all on function private\.clear_restrictions_on_unsuspend\(\) from public, anon, authenticated/);
  for (const f of ["supabase/schema.sql", "supabase/parts/schema-part-4-of-4.sql"]) {
    assert.ok(read(f).includes("create trigger profiles_clear_restrictions_on_unsuspend"), f);
  }
});
