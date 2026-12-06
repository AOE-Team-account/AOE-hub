import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { policyTabTitle } from "../../src/lib/policies/title.ts";
import { parseFrontmatter } from "../policies/check-md-vs-docx.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));

test("the tab title never says AOEhub twice, for every policy page in en, zh-CN and zh-TW", () => {
  const dir = `${root}/content/policies`;
  const files = fs.readdirSync(dir).filter((f) => /\.(en|zh-CN|zh-TW)\.md$/.test(f) && !f.startsWith("._"));
  assert.ok(files.length >= 10);
  for (const f of files) {
    const title = parseFrontmatter(fs.readFileSync(`${dir}/${f}`, "utf8")).meta.title;
    const tab = policyTabTitle(title);
    assert.equal((tab.match(/AOEhub/g) ?? []).length, 1, `${f}: ${tab}`);
  }
});

test("a title without the site name gets ' — AOEhub'; the page uses the helper", () => {
  assert.equal(policyTabTitle("AOEhub Terms of Use"), "AOEhub Terms of Use");
  assert.equal(policyTabTitle("AOEhub 使用条款"), "AOEhub 使用条款");
  assert.equal(policyTabTitle("Contact"), "Contact — AOEhub");
  assert.match(fs.readFileSync(`${root}/src/app/policy/[slug]/page.tsx`, "utf8"), /policyTabTitle\(doc\.title\)/);
});

test("the auto-check prompt heading is TERMS OF USE", () => {
  const s = fs.readFileSync(`${root}/src/lib/moderation/auto-check.ts`, "utf8");
  assert.match(s, /\nTERMS OF USE:\n/);
  assert.doesNotMatch(s, /TERMS AND CONDITIONS/);
});
