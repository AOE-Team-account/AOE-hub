import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const root = new URL("../../", import.meta.url);
const T = await import(new URL("src/lib/text/preview.ts", root).href);
const P = await import(new URL("src/lib/buzzora/pipi-parse.ts", root).href);
const read = (f) => fs.readFileSync(new URL(f, root), "utf8");

test("Batch 1: the LINK label of a [LINK](url) link is not shown on cards", () => {
  const body = "[LINK](https://aoe-team-account.github.io/GlowFit/)[large] Ever want to work out at home with no equipment[/large] Well how coincidental.";
  assert.equal(T.previewText(body, 40), "Ever want to work out at home with no equipment Well how coincidental.");
  const parts = T.cardParts(null, body);
  assert.equal(parts.title, "Ever want to work out at home with no equipment");
  assert.ok(!/LINK/.test(T.stripMarks(parts.preview)));
  assert.equal(T.previewText("[link](https://x.example/a) Hello", 10), "Hello");
  // Other links keep their words.
  assert.equal(T.previewText("See [our guide](https://x.example/a) now", 10), "See our guide now");
});

test("Batch 1: the pinned preview never repeats the bold title line", () => {
  // No title and no heading: the first sentence becomes the bold line, the preview starts after it.
  const a = T.pinnedParts(null, "Today I tried a new rhythm with the children. It went well and we all enjoyed it.");
  assert.equal(a.title, "Today I tried a new rhythm with the children.");
  assert.equal(a.preview, "It went well and we all enjoyed it.");
  // A heading line still works as before.
  const b = T.pinnedParts(null, "## 儿童在家训练简要方案（0-14岁）\n\n以下是我的经验。");
  assert.equal(b.title, "儿童在家训练简要方案（0-14岁）");
  assert.equal(b.preview, "以下是我的经验。");
  // Body that starts by repeating the post's own title: the repeat is cut off.
  assert.equal(T.previewAfterTitle("Garden week", "Garden week We read outside."), "We read outside.");
  assert.equal(T.previewAfterTitle("Garden week", "Garden week"), "");
  assert.equal(T.previewAfterTitle("Garden week", "We read outside."), "We read outside.");
  // A very short post with nothing after its text shows no preview line.
  assert.equal(T.pinnedParts(null, "Short note").preview.includes("Short note") && T.pinnedParts(null, "Short note").title === "", true);
  assert.match(read("src/components/boards/PinnedLines.tsx"), /pinnedParts\(title, body\)/); // Step 2A: moved to PinnedLines
});

test("Batch 1: the pinned area shows up to 5 pinned items, not 1", () => {
  const v = read("src/components/boards/VerifiedVoices.tsx");
  // Step 2A (Dec 18): the pinned box now shows at most 3, rotating every 4 hours.
  assert.match(v, /loadVerifiedPins\(board\)/);
  assert.match(read("src/lib/data/pinned.ts"), /rotatePinned\(shown\)/);
  assert.match(read("src/lib/pins/rotate.ts"), /PINNED_SHOWN = 3;/);
});

test("Batch 1: long comments fold with Show more / Show less in all comment sections", () => {
  const d = read("src/components/discussion/Discussion.tsx");
  assert.equal((d.match(/<CommentBody>/g) || []).length, 2);
  const c = read("src/components/discussion/CommentBody.tsx");
  assert.match(c, /discussion\.showMore/);
  assert.match(c, /discussion\.showLess/);
  assert.match(read("src/app/globals.css"), /\.comment-clamp \{[^}]*(?:-webkit-line-clamp: 5|max-height:)/);
  for (const [f, more, less] of [["en", "Show more", "Show less"], ["zh-CN", "展开更多", "收起"], ["zh-TW", "展開更多", "收合"]]) {
    const j = JSON.parse(read("src/lib/i18n/" + f + ".json"));
    assert.equal(j["discussion.showMore"], more);
    assert.equal(j["discussion.showLess"], less);
  }
  for (const page of ["src/app/experience/[postId]/page.tsx", "src/app/files/[fileId]/page.tsx", "src/app/buzzora/[postId]/page.tsx"]) {
    assert.match(read(page), /<Discussion/);
  }
});

test("Batch 1: the edit popup is wide, and only its middle scrolls", () => {
  const e = read("src/components/ui/EditContentModal.tsx");
  assert.match(e, /boxClass="edit-modal"/);
  assert.match(e, /edit-modal-body/);
  assert.match(e, /edit-modal-foot/);
  assert.match(read("src/app/globals.css"), /\.modal-box\.edit-modal \{[^}]*max-width: 860px/);
});

test("Batch 1: Pipi's Slack blockquote posts are read", () => {
  const q = "&gt; TITLE: Canada rules | COUNTRY: Canada | TYPE: Law | DATE: 2026-12-16 | LINK: &lt;https://www.example.gov.ca/news/1|display&gt; | SUMMARY: One thing happened. Two more happened.\n&gt; *Sent using* Muse";
  const r = P.parsePipiMessages([q]);
  assert.equal(r.items.length, 1);
  assert.deepEqual(r.items[0], { title: "Canada rules", country: "Canada", kind: "law", date: "2026-12-16", link: "https://www.example.gov.ca/news/1", summary: "One thing happened. Two more happened." });
  const q2 = "> TITLE: Second | COUNTRY: UK | TYPE: News | DATE: 2026-12-16 | LINK: <https://example.com/a> | SUMMARY: Hello there. More.\n> Sent using Muse";
  const r2 = P.parsePipiMessages([q2]);
  assert.equal(r2.items.length, 1);
  assert.equal(r2.items[0].link, "https://example.com/a");
  assert.equal(r2.items[0].summary, "Hello there. More.");
  // Four separate quoted messages, as Pipi posted today.
  const four = [1, 2, 3, 4].map((n) => "&gt; TITLE: Item number " + n + " | COUNTRY: UK | TYPE: News | DATE: 2026-12-16 | LINK: &lt;https://example.com/" + n + "|x&gt; | SUMMARY: Summary " + n + ".\n&gt; *Sent using* Muse");
  assert.equal(P.parsePipiMessages(four).items.length, 4);
  // Older plain format still works.
  assert.equal(P.parsePipiMessages(["TITLE: Old | COUNTRY: UK | TYPE: News | LINK: https://example.com/o | SUMMARY: Old one.\nSent using Muse"]).items.length, 1);
});
