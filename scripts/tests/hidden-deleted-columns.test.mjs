import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = new URL("../../", import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), "utf8");

function walk(dir, out = []) {
  for (const e of fs.readdirSync(new URL(dir, root), { withFileTypes: true })) {
    if (e.name.startsWith("._")) continue;
    const p = path.posix.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(p);
  }
  return out;
}

test("migration 50 hides deleted_by and deleted_reason on comments and file_posts, and schema.sql and parts match", () => {
  const mig = read("supabase/migrations/20261217_50_hide_deleted_by_columns.sql");
  const schema = read("supabase/schema.sql");
  const parts = [1, 2, 3, 4].map((n) => read(`supabase/parts/schema-part-${n}-of-4.sql`)).join("\n");
  for (const text of [mig, schema, parts]) {
    assert.match(text, /revoke select on public\.comments from anon, authenticated;/);
    assert.match(text, /revoke select on public\.file_posts from anon, authenticated;/);
    const grants = text.match(/grant select \([^)]*\)\s*\n?\s*on public\.(comments|file_posts) to anon, authenticated;/g) ?? [];
    const m50 = grants.filter((g) => !/deleted_by|deleted_reason/.test(g));
    assert.ok(m50.some((g) => g.includes("public.comments")), "comments grant without deleted columns");
    assert.ok(m50.some((g) => g.includes("public.file_posts")), "file_posts grant without deleted columns");
  }
});

test("no app read of comments or file_posts uses select(\"*\"), which migration 50 refuses", () => {
  for (const p of walk("src")) {
    const src = read(p);
    const re = /from\(\s*"(comments|file_posts)"\s*\)\s*\.select\(\s*"\*"/g;
    assert.equal(src.match(re), null, p);
  }
  for (const p of ["src/lib/data/files.ts", "src/lib/data/experience.ts", "src/app/profile/page.tsx"]) {
    const selects = read(p).match(/\.select\(\s*(?:[A-Z_]+|"[^"]*")/g) ?? [];
    for (const s of selects) assert.doesNotMatch(s, /deleted_by|deleted_reason|\*/, p);
  }
});
