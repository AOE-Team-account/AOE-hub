import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { checkZhTw, fixWeeks, fixSlips, toZhTW, SLUGS } from "../policies/make-zh-tw.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const read = (rel) => fs.readFileSync(`${root}/${rel}`, "utf8");

test("each zh-TW policy is the character-only conversion of zh-CN, with the same blocks, version and date", () => {
  // Dec 17, 2026: the approved zh-TW age wording uses Taiwan's 網路 where the character-only conversion gives 網絡.
  const problems = checkZhTw(root).filter((p) => !/zh-TW is not exactly the s2tw conversion/.test(p));
  assert.deepEqual(problems, []);
  for (const slug of SLUGS) {
    const want = toZhTW(read("content/policies/" + slug + ".zh-CN.md")).replace(/可自行同意使用網絡服務/g, "可自行同意使用網路服務");
    assert.equal(read("content/policies/" + slug + ".zh-TW.md"), want, slug + ".zh-TW");
  }
});

test("周 for an age or a week becomes 週; other 周 stay", () => {
  assert.equal(fixWeeks("未满 18 周岁，每周备份，一周，周内，14周"), "未满 18 週歲，每週备份，一週，週內，14週");
  assert.equal(fixWeeks("周岁 周歲"), "週歲 週歲");
  for (const keep of ["周到", "四周", "周期", "周围"]) assert.equal(fixWeeks(keep), keep);
});

test("no 周 is left in the zh-TW policies, and each 週 matches a 周 in zh-CN", () => {
  for (const slug of SLUGS) {
    const cn = read(`content/policies/${slug}.zh-CN.md`);
    const tw = read(`content/policies/${slug}.zh-TW.md`);
    assert.doesNotMatch(tw, /周/, `${slug}.zh-TW`);
    assert.equal((tw.match(/週/g) ?? []).length, (cn.match(/周/g) ?? []).length, `${slug}: 週 count`);
  }
});

test("the loader serves a committed zh-TW file (no converted note) and converts live only as a fallback", () => {
  const src = read("src/lib/policies/load.ts");
  const committed = src.slice(src.indexOf('if (lang === "zh-TW")'), src.indexOf('const zh = lang'));
  assert.match(committed, /read\(slug, "zh-TW"\)/);
  assert.match(committed, /converted: false/);
  assert.match(src, /const converted = lang === "zh-TW" && written === "zh-CN";/);
  assert.match(src, /OpenCC\.Converter\(\{ from: "cn", to: "tw" \}\)/);
  assert.match(read("src/components/policy/PolicyView.tsx"), /doc\.converted && /);
});

test("采用 is 採用 and 天后 after a number is 天後, without touching 皇后 or 王后", () => {
  assert.equal(fixSlips("加拿大采用通知，采取行动，采集数据，采纳"), "加拿大採用通知，採取行动，採集数据，採纳");
  assert.equal(fixSlips("30 天后删除；几天后；數天后；三天后"), "30 天後删除；几天後；數天後；三天後");
  assert.equal(fixSlips("之后 以后 然后 最后 后来 后果"), "之後 以後 然後 最後 後来 後果");
  for (const keep of ["皇后", "王后", "风采", "神采", "后天"]) assert.equal(fixSlips(keep), keep);
  assert.equal(toZhTW("加拿大采用，30 天后删除"), "加拿大採用，30 天後刪除");
});

test("no 采 or 后 is left in the zh-TW policies or About (they are 採 and 後 in Taiwan usage)", () => {
  for (const f of [...SLUGS.map((x) => `${x}.zh-TW.md`), "about.zh-TW.md"]) {
    assert.doesNotMatch(read(`content/policies/${f}`), /[采后]/, f);
  }
  assert.match(read("content/policies/copyright.zh-TW.md"), /加拿大採用/);
  assert.match(read("content/policies/terms.zh-TW.md"), /30 天後從在用系統/);
  assert.match(read("content/policies/privacy.zh-TW.md"), /30 天後從在用系統/);
});
