import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const root = new URL("../../", import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), "utf8");

test("publishing shows a success state and blocks a second submit", () => {
  const src = read("src/app/files/new/page.tsx");
  assert.match(src, /if \(inFlight\.current \|\| posted\) return;/);
  assert.match(src, /setPosted\(true\);\s*setStatusMessage\(t\("upload\.posted"\)\)/);
  assert.match(src, /disabled=\{!canSubmit \|\| submitting \|\| posted\}/);
  // A failure lets the member try again.
  assert.match(src, /const fail = \(message: string\) => \{\s*inFlight\.current = false;/);
});

test("files are sent in parallel with a small limit", () => {
  const src = read("src/app/files/new/page.tsx");
  assert.match(src, /Math\.min\(3, instructions\.length\)/);
  assert.doesNotMatch(src, /for \(let i = 0; i < instructions\.length; i\+\+\)/);
});

test("server upload checks stay in place while running side by side", () => {
  const done = read("src/app/api/upload/complete/route.ts");
  for (const check of ["inspectDangerousMagicBytes(head)", "isRefusedArchiveContent(", "blocked_file_hashes", "sealStaged("]) assert.ok(done.includes(check), check);
  assert.match(done, /Math\.min\(4, wanted\.length\)/);
  const init = read("src/app/api/upload/init/route.ts");
  assert.match(init, /isBlockedFileName\(f\.name\)/);
  assert.match(init, /Promise\.allSettled\(specs\.map/);
});

test("posted message exists in all three languages", () => {
  for (const lang of ["en", "zh-CN", "zh-TW"]) assert.ok(JSON.parse(read(`src/lib/i18n/${lang}.json`))["upload.posted"], lang);
});
