import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { checkZhTw, fixWeeks, SLUGS } from "../policies/make-zh-tw.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const read = (rel) => fs.readFileSync(`${root}/${rel}`, "utf8");

test("each zh-TW policy is the character-only conversion of zh-CN, with the same blocks, version and date", () => {
  assert.deepEqual(checkZhTw(root), []);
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
