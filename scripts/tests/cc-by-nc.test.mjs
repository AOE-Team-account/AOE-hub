import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const read = (rel) => fs.readFileSync(`${root}/${rel}`, "utf8");
const i18n = { en: JSON.parse(read("src/lib/i18n/en.json")), "zh-CN": JSON.parse(read("src/lib/i18n/zh-CN.json")), "zh-TW": JSON.parse(read("src/lib/i18n/zh-TW.json")) };
const LICENCE = "https://creativecommons.org/licenses/by-nc/4.0/";
const LEO = "/home/box/projects/AOE-Hub/files/cc-by-nc-strings-2026-12-06/leo-cc-strings.md";

test("upload.freeNotice and the file page label are exactly Leo's strings", { skip: !fs.existsSync(LEO) && "Leo's strings file is not on this computer" }, () => {
  const s = fs.readFileSync(LEO, "utf8");
  const a = s.split("## (b)")[0];
  const c = s.split("## (c)")[1];
  const line = (block, lang) => block.match(new RegExp(`^${lang}: (.+)$`, "m"))[1].trim();
  assert.equal(i18n.en["upload.freeNotice"], line(a, "EN"));
  assert.equal(i18n["zh-CN"]["upload.freeNotice"], line(a, "zh-CN"));
  assert.equal(i18n["zh-TW"]["upload.freeNotice"], line(a, "zh-TW"));
  assert.equal(i18n.en["file.licence"], line(c, "EN"));
  assert.equal(i18n["zh-CN"]["file.licence"], line(c, "zh-CN"));
  assert.equal(i18n["zh-TW"]["file.licence"], line(c, "zh-TW"));
});

test("the upload page and the file page link to the licence, opening safely", () => {
  for (const f of ["src/app/files/new/page.tsx", "src/app/files/[fileId]/page.tsx"]) {
    const src = read(f);
    const a = src.match(new RegExp(`<a href="${LICENCE}"[^>]*>`));
    assert.ok(a, `${f} links to the licence`);
    assert.match(a[0], /target="_blank"/);
    assert.match(a[0], /rel="noopener noreferrer"/);
  }
  assert.match(read("src/app/files/[fileId]/page.tsx"), /t\("file\.licence"\)/);
});

test("the final Terms already carry CC BY-NC 4.0 and the old remix bullet is gone", () => {
  const en = read("content/policies/terms.en.md");
  const zh = read("content/policies/terms.zh-CN.md");
  assert.match(en, /Everything you upload is shared under CC BY-NC 4\.0/);
  assert.match(zh, /CC BY-NC 4\.0/);
  assert.doesNotMatch(en, /remix it \(with or without credit\)/);
});

test("the upload confirmation quoted in the Terms equals upload.freeNotice in en, zh-CN and zh-TW", () => {
  const quote = (file, start) => {
    const line = read(`content/policies/${file}`).split("\n").find((l) => l.startsWith(start));
    return line.match(/\*"([^*]+)"\*/)[1];
  };
  assert.equal(quote("terms.en.md", "Before each upload you confirm"), i18n.en["upload.freeNotice"]);
  assert.equal(quote("terms.zh-CN.md", "每次上传前"), i18n["zh-CN"]["upload.freeNotice"]);
  assert.equal(quote("terms.zh-TW.md", "每次上傳前"), i18n["zh-TW"]["upload.freeNotice"]);
});
