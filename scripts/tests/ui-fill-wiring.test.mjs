import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (p) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

test("/api/i18n/fill needs a signed-in member and has its own rate limits", () => {
  const src = read("src/app/api/i18n/fill/route.ts");
  assert.match(src, /auth\.getUser\(\)/);
  assert.match(src, /status: 401/);
  assert.match(src, /rateLimitedShared\(`i18nfill:u:/);
  assert.match(src, /rateLimitedShared\(`i18nfill:l:/);
  assert.match(src, /isStaticLanguage\(lang\)/); // never for en, zh-CN, zh-TW
});

test("the quiet trigger starts only for a signed-in member with an AI-added language, once per visit", () => {
  const src = read("src/components/layout/UiLanguageFill.tsx");
  assert.match(src, /!hydrated \|\| !user \|\| isStaticLanguage\(lang\) \|\| tried\.has\(lang\)/);
  assert.match(read("src/components/layout/AppShell.tsx"), /<UiLanguageFill \/>/);
});

test("the failure table is in the migration, schema.sql and a parts copy, closed to the API roles", () => {
  const migration = read("supabase/migrations/20261206_25_ui_string_tries.sql");
  const schema = read("supabase/schema.sql");
  const parts = [1, 2, 3, 4].map((n) => read(`supabase/parts/schema-part-${n}-of-4.sql`)).join("\n");
  for (const text of [migration, schema, parts]) {
    assert.match(text, /create table if not exists public\.ui_string_tries/);
    assert.match(text, /alter table public\.ui_string_tries enable row level security/);
    assert.match(text, /revoke all on public\.ui_string_tries, public\.ui_fill_rest from anon, authenticated/);
    assert.match(text, /create table if not exists public\.ui_fill_rest/);
    assert.match(text, /alter table public\.ui_fill_rest enable row level security/);
    assert.match(text, /function public\.bump_ui_string_tries/);
    assert.match(text, /function public\.note_ui_fill_outcome/);
    assert.match(text, /revoke all on function public\.note_ui_fill_outcome\(text, boolean\) from public, anon, authenticated/);
    assert.match(text, /ui_fill_daily_cap/);
  }
});

test("the AI-language routes accept only the canonical code, and the add step maps look-alikes to the built-in languages", () => {
  assert.match(read("src/app/api/i18n/fill/route.ts"), /normalizeLangCode\(lang\) !== lang/);
  assert.match(read("src/app/api/i18n/add/route.ts"), /normalizeLangCode\(body\.lang\) !== body\.lang/);
  assert.match(read("src/lib/translate/ui-languages.ts"), /normalizeLangCode\(code\)/);
});

test("an empty AI answer is caught as unusable, paging stops on an empty page, and a rest-table read error fails closed", () => {
  const fill = read("src/lib/translate/ui-fill.ts");
  const langs = read("src/lib/translate/ui-languages.ts");
  assert.match(fill, /empty answer/i);
  assert.match(fill, /isProviderUnreachable/);
  assert.match(fill, /from \+= rows\.length/);
  assert.match(fill, /if \(rows\.length === 0\) break/);
  assert.match(langs, /if \(error\) throw new Error\("Could not read the rest state."\)/);
  assert.match(langs, /empty answer/i);
  assert.match(langs, /readAllPages/);
});
