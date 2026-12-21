import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const root = new URL("../../", import.meta.url);
const T = await import(new URL("src/lib/text/preview.ts", root).href);
const read = (f) => fs.readFileSync(new URL(f, root), "utf8");
const U = "https://aoe-team-account.github.io/GlowFit/";

test("LINK label: the post page drops a leading [LINK](url) in the original and in every saved translation shape", () => {
  // Live shapes (Dec 21, 2026): the 3 posts and their 9 saved zh-CN / zh-TW / fr translations all start this way.
  assert.equal(T.stripLeadingLinkLabel("[LINK](" + U + ")[large] Ever want to work out at home"), "[large] Ever want to work out at home");
  assert.equal(T.stripLeadingLinkLabel("[LINK](" + U + ") [large]if you ever need"), "[large]if you ever need");
  assert.equal(T.stripLeadingLinkLabel("[LINK](" + U + ")[large] 是否曾想过在家锻炼"), "[large] 是否曾想过在家锻炼");
  assert.equal(T.stripLeadingLinkLabel("[LINK](" + U + ")[large] Vous avez"), "[large] Vous avez");
  // Case, spaces and line breaks.
  assert.equal(T.stripLeadingLinkLabel("\n  [link](" + U + ")\nHello"), "\n  Hello");
  assert.equal(T.stripLeadingLinkLabel("[ Link ]( " + U + " ) Hello"), "Hello");
  assert.equal(T.stripLeadingLinkLabel("[LINK](<" + U + ">) Hello"), "Hello");
});

test("LINK label: translated leading link words are dropped too", () => {
  for (const w of ["链接", "連結", "连结", "リンク", "링크", "LIEN", "Lien", "ENLACE", "Enlace", "Collegamento", "Ссылка", "URL"]) {
    assert.equal(T.stripLeadingLinkLabel("[" + w + "](" + U + ")[large] Text"), "[large] Text", w);
  }
});

test("LINK label: HTML <a>LINK</a> and a bare leading LINK before a URL", () => {
  assert.equal(T.stripLeadingLinkLabel('<p><a href="https://x.example/a">LINK</a> Hello <a href="https://y.example/b">LINK</a></p>'), '<p>Hello <a href="https://y.example/b">LINK</a></p>');
  assert.equal(T.stripLeadingLinkLabel('<a href="https://x.example/a"><strong>链接</strong></a> 你好'), "你好");
  assert.equal(T.stripLeadingLinkLabel("LINK: https://x.example/a text"), "text");
  assert.equal(T.stripLeadingLinkLabel("LINK https://x.example/a text"), "text");
});

test("LINK label: normal links and normal sentences are not changed", () => {
  for (const s of [
    "[My site](https://x.example) hello",
    "See [LINK](https://x.example/a) later",
    "Linked lists are fun",
    "Link your account to Google",
    "Link [large]your[/large] work",
    "Links to good apps\nHere they are.",
    "[large] web app installation tutorial[/large]",
    "## 儿童在家训练简要方案（0-14岁）\n\n以下是我的经验。",
    "链接很有用",
    "",
  ]) assert.equal(T.stripLeadingLinkLabel(s), s, s);
  assert.equal(T.stripLeadingLinkLabel(null), "");
});

test("LINK label: card and pinned previews never show LINK or its translations", () => {
  const bodies = [
    "[LINK](" + U + ")[large] Ever want to work out at home[/large] Well how coincidental.",
    "[LINK](" + U + ")[large] 是否曾想过在家锻炼[/large] 好巧。",
    "[链接](" + U + ")[large] 是否曾想过在家锻炼[/large] 好巧。",
    "[連結](" + U + ") [large]如果你曾想[/large] 好巧。",
    "[LIEN](" + U + ")[large] Vous avez[/large] texte.",
    "[リンク](" + U + ") テスト本文。",
    "LINK https://x.example/a Some text after.",
    '<p><a href="https://x.example/a">LINK</a> Hello there.</p>',
  ];
  for (const b of bodies) {
    const parts = T.cardParts(null, b);
    const shown = T.previewText(parts.preview, 40) + " " + T.previewText(parts.title, 25);
    assert.ok(!/\bLINK\b|链接|連結|LIEN|リンク/i.test(shown), b + " -> " + shown);
    const pin = T.pinnedTranslatedParts(null, "[LINK](" + U + ")x", { title: null, body: b });
    assert.ok(!/\bLINK\b|链接|連結|LIEN|リンク/i.test(T.previewText(pin.title, 25) + " " + T.previewText(pin.preview, 25)), "pinned " + b);
  }
  // Normal link text stays in previews.
  assert.equal(T.previewText("[My site](https://x.example) hello", 40), "My site hello");
  assert.equal(T.previewText("Link your account to Google", 40), "Link your account to Google");
});

test("LINK label: text sent to the translator has no leading label", () => {
  assert.equal(T.textForTranslation("[LINK](" + U + ")[large] Ever"), "[large] Ever");
  assert.equal(T.textForTranslation("Plain post"), "Plain post");
});

test("LINK label: wiring — full post views and the translation server clean translated text", () => {
  const tr = read("src/components/ui/Translated.tsx");
  assert.match(tr, /hideLabel \? stripLeadingLinkLabel\(full\) : full/);
  assert.match(tr, /<RichHtml html=\{shownHtml!\}/);
  const server = read("src/lib/translate/content.ts");
  assert.match(server, /needAi\.push\(\{ req, hash, text: stripLeadingLinkLabel\(text\)\.slice/);
  assert.match(server, /r\.text = stripLeadingLinkLabel\(r\.text\)/);
  for (const f of ["src/app/experience/[postId]/page.tsx", "src/app/buzzora/[postId]/page.tsx", "src/app/files/[fileId]/page.tsx"]) {
    assert.match(read(f), /<Translated[^>]*\brich\b/, f);
  }
});
