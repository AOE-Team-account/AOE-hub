import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const root = new URL("../../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const { cleanFormattedText, cleanText } = await import(new URL("src/lib/buzzora/text.ts", root).href);

test("staff Buzzora text keeps the formatting marks and https links as typed", () => {
  const typed = "## Heading\n**bold** *italic* __under__ ~~strike~~\n- one\n- two\n> quote\nSee [the rule](https://example.gov/rule)";
  assert.equal(cleanFormattedText(typed, 1600), typed);
  // The old AI cleaner removed the link address, which broke a toolbar link.
  assert.notEqual(cleanText(typed, 1600), typed);
});

test("staff Buzzora text still drops HTML, control and direction characters, and extra blank lines", () => {
  assert.equal(cleanFormattedText("<b>hi</b>  there\u0007\u202e\r\n\n\n\nend", 1600), "hi there\n\nend");
  assert.equal(cleanFormattedText(123, 10), "");
  assert.equal(cleanFormattedText("abcdef", 3), "abc");
});

test("the Watchers' news form uses the same formatting toolbar as Post an Experience", () => {
  const form = read("src/components/buzzora/StaffTools.tsx");
  const composer = form.slice(form.indexOf("export function BuzzComposer"), form.indexOf("export function BuzzMove"));
  assert.equal((composer.match(/<RichTextEditor/g) ?? []).length, 2); // summary and limits
  assert.doesNotMatch(composer, /<textarea/);
  assert.match(read("src/app/experience/new/page.tsx"), /<RichTextEditor/);
  const route = read("src/app/api/buzzora/post/route.ts");
  assert.match(route, /summary = cleanFormattedText\(b\.summary, 1600\), limits = cleanFormattedText\(b\.limits, 600\)/);
});

test("Buzzora list and post page draw the body with its formatting, with translation and Show original", () => {
  for (const p of ["src/app/buzzora/[postId]/page.tsx"]) {
    assert.match(read(p), /field="body" text=\{post\.body\}[^>]*\brich\b[^>]*\bnote\b/, p);
  }
  assert.match(read("src/app/buzzora/BuzzoraBoardClient.tsx"), /field="body" text=\{post\.body\}[^>]*previewWords=\{40\}/);
  assert.match(read("src/components/ui/Translated.tsx"), /rich && !previewWords \? <RichText text=\{shown\}/);
});
