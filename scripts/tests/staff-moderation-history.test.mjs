import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const root = new URL("../../", import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), "utf8");
const name = "20270101_75_staff_read_moderation_history.sql";
const body = read("supabase/migrations/" + name).replace(/--.*$/gm, "");
const ui = read("src/components/review/ModerationHistoryCard.tsx");

// Role behavior is checked on a throwaway Postgres by scripts/tests/local-db/moderation-unsuspend-history.sql.
test("moderation history is readable only by the unlocked Creator, Watchers and Deacons", () => {
  assert.match(body, /private\.has_role\(v_uid, 'creator'\) then\s+return coalesce\(private\.creator_unlocked\(false\), false\)/);
  assert.match(body, /private\.has_role\(v_uid, 'watcher'\) or private\.has_role\(v_uid, 'deacon'\)/);
  assert.match(body, /private\.author_is_active\(v_uid\)/);
  assert.match(body, /require_2fa_staff.*private\.is_aal2\(\)/s);
  assert.match(body, /return false;\s+end;\s+\$\$;/);
  assert.equal((body.match(/if not private\.can_read_moderation_history\(\) then\s+raise exception/g) ?? []).length, 2);

  for (const fn of ["public.staff_find_moderation_accounts(text)", "public.staff_moderation_history(uuid)"]) {
    assert.ok(body.includes("revoke all on function " + fn + " from public, anon;"), fn);
    assert.ok(body.includes("grant execute on function " + fn + " to authenticated, service_role;"), fn);
  }
});

test("the new moderation history access cannot change records or existing policies", () => {
  assert.doesNotMatch(body, /\b(insert\s+into|update\s+public\.|delete\s+from|truncate|create\s+policy|alter\s+policy|drop\s+policy)\b/i);
  assert.equal((body.match(/\bstable\b/g) ?? []).length, 3);
  assert.match(body, /public\.warnings/);
  assert.match(body, /public\.restrictions/);
  assert.match(body, /public\.activity_log/);
  assert.match(body, /public\.moderation_archive/);
  assert.doesNotMatch(body, /'actor_id'|'issued_by'|'email'/);
  for (const f of ["supabase/schema.sql", "supabase/parts/schema-part-4-of-4.sql"]) {
    assert.ok(read(f).includes("create or replace function public.staff_moderation_history"), f);
    assert.ok(read(f).includes("create or replace function public.staff_find_moderation_accounts"), f);
  }
});

test("staff and Creator review panels share a read-only moderation history view", () => {
  assert.match(read("src/components/review/ReviewPanel.tsx"), /<ModerationHistoryCard \/>/);
  assert.match(read("src/app/mod/page.tsx"), /<ReviewPanel/);
  assert.match(read("src/app/creator/CreatorClient.tsx"), /<ReviewPanel/);
  const calls = [...ui.matchAll(/\.rpc\("([^"]+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual(calls, ["staff_find_moderation_accounts", "staff_moderation_history"]);
  assert.doesNotMatch(ui, /\.(insert|update|delete|upsert|from)\(/);

  const keys = Object.keys(JSON.parse(read("src/lib/i18n/en.json"))).filter((k) => k.startsWith("modHistory."));
  assert.ok(keys.length > 0);
  for (const lang of ["zh-CN", "zh-TW"]) {
    const d = JSON.parse(read("src/lib/i18n/" + lang + ".json"));
    for (const k of keys) {
      assert.ok(typeof d[k] === "string" && d[k].length > 0, lang + " " + k);
      if (lang === "zh-TW") assert.doesNotMatch(d[k], /您/);
    }
  }
});
