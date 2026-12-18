import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const root = new URL("../../", import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), "utf8");
const { stripMarks, previewText } = await import(new URL("src/lib/text/preview.ts", root).href);

test("A: previews drop the formatting marks", () => {
  assert.equal(stripMarks("## Title\n**bold** and *it* [a](https://x.com)\n- one\n1. two\n> q [large]big[/large]"), "Title bold and it a one two q big");
  assert.equal(stripMarks("__u__ ~~s~~"), "u s");
  const long = Array.from({ length: 60 }, (_, i) => "w" + i).join(" ");
  const p = previewText(long, 40);
  assert.ok(p.endsWith("…"));
  assert.equal(p.slice(0, -1).split(" ").length, 40);
  assert.equal(previewText("short text", 40), "short text");
  const zh = previewText("学习".repeat(60), 25);
  assert.equal(zh.length, 51);
});

test("A: board cards and pinned lists use previews", () => {
  for (const f of ["src/app/experience/ExperienceBoardClient.tsx", "src/app/buzzora/BuzzoraBoardClient.tsx", "src/app/files/FileBoardClient.tsx"]) {
    assert.match(read(f), /previewWords=\{40\}|<CardPreview /, f); // CardPreview draws the preview with previewWords
  }
  assert.match(read("src/app/experience/ExperienceBoardClient.tsx"), /href=\{`\/experience\/\$\{pinned\.id\}`\}/);
  assert.match(read("src/components/boards/PinnedLines.tsx"), /previewText\([^)]*, 25\)/); // Step 2A: pinned lines moved to PinnedLines (25 words)
  assert.match(read("src/components/profile/VerifiedPinsCard.tsx"), /previewText\(/);
});

test("B: only the person who pinned an item can unpin it", () => {
  const ui = read("src/components/boards/CreatorUnpinButton.tsx");
  assert.match(ui, /if \(!user \|\| user\.id !== pinnerId\) return null;/);
  assert.doesNotMatch(ui, /isCreator/);
  const mig = read("supabase/migrations/20261217_53_unpin_only_by_pinner.sql");
  assert.doesNotMatch(mig, /has_role/);
  assert.match(mig, /Only the person who pinned it can unpin it\./);
  assert.ok(read("supabase/schema.sql").includes(mig.slice(mig.indexOf("create or replace function")).trim()));
  assert.match(read("supabase/schema.sql"), /\$function\$;\n/);
});

test("C: PayPal link carries the chosen amount", () => {
  const s = read("src/app/support/SupportPageClient.tsx");
  // Since the US$/CA$ switch (Dec 17, 2026): every tile and the own amount use the chosen currency.
  assert.match(s, /paypalHref\(selected, customAmount, currency\)/);
  assert.match(s, /TILE_AMOUNTS: Record<number, number> = \{ 1: 5, 2: 10, 3: 20 \}/);
  assert.equal(read("src/app/support/placeholders.ts").includes('PAYPAL_ME_URL = "https://www.paypal.com/paypalme/AOEivan"'), true);
});
