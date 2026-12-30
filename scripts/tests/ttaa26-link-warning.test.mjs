import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { register } from "node:module";
register(new URL("./ts-alias-loader.mjs", import.meta.url));
const read = (p) => fs.readFileSync(new URL("../../" + p, import.meta.url), "utf8");
const { checkLinkSafety } = await import("../../src/lib/links/safety.ts");

test("bit.ly and redirect links fail the shared link-safety check used for the inline warning", () => {
  assert.equal(checkLinkSafety("https://bit.ly/abc").ok, false);
  assert.equal(checkLinkSafety("https://www.google.com/url?q=https://example.com").ok, false);
  assert.equal(checkLinkSafety("https://example.com/lesson").ok, true);
});

test("the link field on /files/new shows the warning inline while typing", () => {
  const src = read("src/app/files/new/page.tsx");
  assert.match(src, /function linkWarningKey/);
  assert.match(src, /row\.kind === "link" && linkWarningKey\(row\.url\)/);
  assert.match(src, /error\.shortenerBlocked/);
});
