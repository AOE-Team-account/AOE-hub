import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const root = new URL("../../", import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), "utf8");

// Same line-mark logic as RichTextEditor.apply for line tools.
function lineMark(value, start, end, prefix) {
  let from = start, to = end;
  while (from < to && value[from] === "\n") from++;
  while (to > from && value[to - 1] === "\n") to--;
  const lineStart = from > 0 ? value.lastIndexOf("\n", from - 1) + 1 : 0;
  const block = value.slice(lineStart, to) || "";
  const marked = block.split("\n").map((l, i) => (prefix === "1. " ? `${i + 1}. ` : prefix) + l).join("\n");
  return value.slice(0, lineStart) + marked + value.slice(to);
}

test("(1) the author's comment menu offers Delete through delete_my_comment", () => {
  const m = read("src/components/discussion/CommentMenu.tsx");
  assert.match(m, /sameId\(user\?\.id, authorId\) \|\| sameId\(sessionId, authorId\)/);
  assert.match(m, /rpc\("delete_my_comment"/);
  const d = read("src/components/discussion/Discussion.tsx");
  assert.equal((d.match(/<CommentMenu /g) ?? []).length, 2);
  assert.doesNotMatch(d, /DeleteOwnComment/);
});

test("(1) the post menu counts the item as mine from the profile or the saved session", () => {
  assert.match(read("src/components/ui/ItemMenu.tsx"), /const mine = sameId\(user\?\.id, authorId\) \|\| sameId\(sessionId, authorId\);/);
});

test("(1) a new comment or reply is added to the list straight away", () => {
  const d = read("src/components/discussion/Discussion.tsx");
  assert.equal((d.match(/fetch\("\/api\/comments"/g) ?? []).length, 2);
  assert.match(read("src/app/api/comments/route.ts"), /\.select\("id, created_at"\)/);
  assert.match(d, /visible\.length === 0/);
});

test("(2) after login the browser loads the next page", () => {
  const l = read("src/app/login/page.tsx");
  assert.match(l, /window\.location\.assign\(target\)/);
  assert.doesNotMatch(l, /router\.push/);
});

test("(3) line tools only mark the selected lines", () => {
  const v = "one\ntwo\nthree";
  // selecting line 2 including the newline before it
  assert.equal(lineMark(v, 3, 7, "- "), "one\n- two\nthree");
  assert.equal(lineMark(v, 3, 7, "1. "), "one\n1. two\nthree");
  assert.equal(lineMark(v, 3, 7, "> "), "one\n> two\nthree");
  // selecting line 2 plus its trailing newline
  assert.equal(lineMark(v, 4, 8, "- "), "one\n- two\nthree");
  // normal selection inside line 2
  assert.equal(lineMark(v, 4, 6, "- "), "one\n- two\nthree");
  // first line
  assert.equal(lineMark(v, 0, 3, "- "), "- one\ntwo\nthree");
  assert.ok(read("src/components/ui/RichTextEditor.tsx").includes("while (from < to && value[from]"), "editor skips leading newlines");
});

test("(4)(5) phone tap targets, AI button moved, search label", () => {
  const css = read("src/app/globals.css");
  assert.match(css, /\.editor-toolbar \.btn\.small[^}]*min-width: 44px !important; min-height: 44px/);
  assert.match(css, /\.ai-fab-fixed\.ai-fab-default \{ top: auto; bottom:/);
  assert.match(read("src/components/ai/AiFab.tsx"), /ai-fab-default/);
  assert.match(read("src/components/layout/TopBar.tsx"), /<label htmlFor="site-search"/);
});

test("(optional) link uses an inline input; migration 52 makes the strike message generic", () => {
  const e = read("src/components/ui/RichTextEditor.tsx");
  assert.doesNotMatch(e, /window\.prompt/);
  const mig = read("supabase/migrations/20261217_52_strike_appeal_generic.sql");
  assert.doesNotMatch(mig, /That strike is not on your record/);
  assert.equal((mig.match(/This appeal cannot be sent for that item\./g) ?? []).length, 2);
  assert.ok(read("supabase/schema.sql").includes(mig.slice(mig.indexOf("CREATE OR REPLACE FUNCTION")).trim()));
});
