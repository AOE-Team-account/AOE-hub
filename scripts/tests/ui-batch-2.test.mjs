import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const root = new URL("../../", import.meta.url);
const T = await import(new URL("src/lib/text/preview.ts", root).href);
const R = await import(new URL("src/lib/pins/rotate.ts", root).href);
const read = (f) => fs.readFileSync(new URL(f, root), "utf8");

test("Step 2A: the post detail page drops a leading [LINK](url) label only", () => {
  assert.equal(
    T.stripLeadingLinkLabel("[LINK](https://aoe-team-account.github.io/AOE-flashcards/) [large]if you ever need to use the space repetition system"),
    "[large]if you ever need to use the space repetition system",
  );
  assert.equal(T.stripLeadingLinkLabel('<p><a href="https://x.example/a">LINK</a> Hello <a href="https://y.example/b">LINK</a></p>'), '<p>Hello <a href="https://y.example/b">LINK</a></p>');
  // Links later in the body, and links with other words, stay.
  assert.equal(T.stripLeadingLinkLabel("See [LINK](https://x.example/a) later"), "See [LINK](https://x.example/a) later");
  assert.equal(T.stripLeadingLinkLabel("[Guide](https://x.example/a) start"), "[Guide](https://x.example/a) start");
  assert.match(read("src/app/experience/[postId]/page.tsx"), /text=\{stripLeadingLinkLabel\(post\.body\)\}/);
});

test("Step 2A: a machine-translated pinned post is split like the original", () => {
  const body = "## 儿童在家训练简要方案（0-14岁）\n\n以下是我对我的两个女儿，从 0 到 14 岁在家教育的习惯养成经验。";
  const translated = "## Brief home training plan for children (ages 0-14)\n\nHere is my experience of home education with my two daughters, from 0 to 14.";
  const p = T.pinnedTranslatedParts(null, body, { title: null, body: translated });
  assert.equal(p.title, "Brief home training plan for children (ages 0-14)");
  assert.equal(p.preview, "Here is my experience of home education with my two daughters, from 0 to 14.");
  assert.ok(!p.preview.includes(p.title));
  // No translation: same as the original split.
  const o = T.pinnedParts(null, body);
  assert.deepEqual(T.pinnedTranslatedParts(null, body, { title: null, body: null }), { title: o.title, preview: o.preview });
  // Not translated at all -> component uses original; wiring uses PinnedLines.
  const v = read("src/components/boards/VerifiedVoices.tsx");
  assert.match(v, /<PinnedLines /);
  assert.doesNotMatch(v, /<Translated /);
});

test("Step 2A: the pinned box shows at most 3 pins and rotates every 4 hours", () => {
  const H = 4 * 60 * 60 * 1000;
  const items = ["a", "b", "c", "d", "e", "f", "g"];
  assert.deepEqual(R.rotatePinned(["a", "b"], 0), ["a", "b"]);
  const b0 = R.rotatePinned(items, 10 * H + 5);
  assert.equal(b0.length, 3);
  assert.deepEqual(R.rotatePinned(items, 10 * H + H - 1), b0); // same 4-hour bucket
  const seen = new Set();
  for (let k = 0; k < 7; k++) R.rotatePinned(items, (10 + k) * H).forEach((x) => seen.add(x));
  assert.equal(seen.size, 7); // every pin gets a turn
  assert.notDeepEqual(R.rotatePinned(items, 11 * H), b0);
  assert.match(read("src/components/boards/VerifiedVoices.tsx"), /loadVerifiedPins\(board\)/);
  assert.match(read("src/lib/data/pinned.ts"), /rotatePinned\(shown\)/);
});

test("Step 2A: the shared Buzzora news daily cap default is 2", () => {
  const shared = read("src/lib/buzzora/news-cap.ts");
  assert.match(shared, /BUZZORA_NEWS_DAILY_MAX = 2/);
  assert.match(shared, /getSetting\("buzzora_news_daily_cap", BUZZORA_NEWS_DAILY_MAX\)/);
  assert.match(read("src/lib/buzzora/collect.ts"), /getBuzzoraNewsCap\(\)/);
  assert.doesNotMatch(read("src/lib/buzzora/collect.ts"), /getSetting\("buzzora_daily_cap"/);
});
