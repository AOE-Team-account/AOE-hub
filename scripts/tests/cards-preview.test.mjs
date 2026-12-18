import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const root = new URL("../../", import.meta.url);
const { previewText, cardParts } = await import(new URL("src/lib/text/preview.ts", root).href);
const read = (f) => fs.readFileSync(new URL(f, root), "utf8");
const F = "```";

test("Cards: a 4-space indented code block shows as plain words", () => {
  const t = previewText("Here is a plan:\n\n    wake up at 7\n    read for 20 minutes\n\nIt works.", 40);
  assert.equal(t, "Here is a plan: wake up at 7 read for 20 minutes It works.");
});

test("Cards: a fenced code block and code tags show as plain words", () => {
  const t = previewText("A note:\n\n" + F + "text\nMonday: reading\nTuesday: drawing\n" + F + "\n\nAnd <code>inline code</code> too.", 40);
  assert.equal(t, "A note: Monday: reading Tuesday: drawing And inline code too.");
  assert.equal(previewText("<pre><kbd>Ctrl</kbd> + C</pre>", 40), "Ctrl + C");
});

test("Cards: the title is the post title, or the body's first heading, and the heading leaves the preview", () => {
  // Wen Huang's post: a [large] heading at the start of the body, no title of its own.
  assert.deepEqual(cardParts(null, "[large] web app installation tutorial[/large] How to install a web app on your phone"),
    { title: "web app installation tutorial", preview: "How to install a web app on your phone", titleFromBody: true });
  // AOEivan's post: a plain heading line, then the text.
  assert.deepEqual(cardParts(null, "Brief Home Training Program for Children (Ages 0-14)\nHere is my experience in home training."),
    { title: "Brief Home Training Program for Children (Ages 0-14)", preview: "Here is my experience in home training.", titleFromBody: true });
  assert.deepEqual(cardParts("", "儿童在家训练简要方案（0-14岁）\n以下是我的经验。"),
    { title: "儿童在家训练简要方案（0-14岁）", preview: "以下是我的经验。", titleFromBody: true });
  assert.deepEqual(cardParts(null, "# Garden week\nWe read outside."), { title: "Garden week", preview: "We read outside.", titleFromBody: true });
  assert.deepEqual(cardParts(null, '<p role="heading">Garden week</p><p>We read outside.</p>').title, '<p role="heading">Garden week');
  // Own title wins; a repeated heading is dropped from the preview.
  assert.deepEqual(cardParts("Our year", "# Our year\nBody text."), { title: "Our year", preview: "Body text.", titleFromBody: false });
  assert.deepEqual(cardParts("Our year", "Body text."), { title: "Our year", preview: "Body text.", titleFromBody: false });
  // No title and no heading: preview only.
  assert.deepEqual(cardParts(null, "Short and sweet."), { title: "", preview: "Short and sweet.", titleFromBody: false });
  assert.equal(cardParts(null, "We went to the park today.\nIt was fun.").title, "");
  assert.equal(cardParts(null, "[LINK](https://example.com/app)[large] Ever want to work out at home").title, "");
});

test("Cards: boards, profiles and pinned lists use the shared title + preview", () => {
  for (const f of ["src/app/experience/ExperienceBoardClient.tsx", "src/app/buzzora/BuzzoraBoardClient.tsx", "src/app/profile/page.tsx", "src/app/u/[userId]/page.tsx"]) {
    assert.match(read(f), /<CardPreview /, f);
  }
  assert.match(read("src/components/boards/PinnedLines.tsx"), /(?:card|pinned)Parts\(/); // Step 2A: pinned lines moved to PinnedLines
  const v = read("src/components/boards/PinnedLines.tsx"); // Step 2A: pinned lines moved here
  assert.match(v, /className="pinned-title"/);
  const css = read("src/app/globals.css");
  assert.match(css, /\.pinned-row \.pinned-title[^{]*\{[^}]*font-weight: 700/);
  assert.match(css, /\.board-card \*[^{]*\{[^}]*font-family: var\(--font-body\) !important/);
});
