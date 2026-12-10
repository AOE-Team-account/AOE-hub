import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { policyTabTitle } from "../../src/lib/policies/title.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const read = (f) => fs.readFileSync(`${root}/${f}`, "utf8");
const fm = (t) => Object.fromEntries(t.match(/^---\n([\s\S]*?)\n---/)[1].split("\n").map((l) => [l.slice(0, l.indexOf(":")), l.slice(l.indexOf(":") + 1).trim()]));

test("Contact is final 1.0 in en, zh-CN and zh-TW, with no [[ placeholder", () => {
  for (const l of ["en", "zh-CN", "zh-TW"]) {
    const t = read(`content/policies/contact.${l}.md`);
    const m = fm(t);
    assert.equal(m.version, "1.0", l);
    assert.equal(m.status, "final", l);
    // Same date format as the other policy pages (December 6, 2026 / 2026年12月6日).
    assert.equal(m.updated, l === "en" ? "December 6, 2026" : "2026年12月6日", l);
    assert.doesNotMatch(t, /\[\[|\]\]|\[|\]/, l);
  }
});

test("the page shows 'Version 1.0 · Effective date' (not the draft line, no draft banner) for a final policy", () => {
  const view = read("src/components/policy/PolicyView.tsx");
  assert.match(view, /doc\.draft \? "policy\.version" : "policy\.versionEffective"/);
  assert.match(view, /doc\.draft && <p className="policy-note">/);
  const loader = read("src/lib/policies/load.ts");
  assert.match(loader, /draft: \(.*meta\.status \?\? "draft"\) !== "final"/);
});

test("the Contact tab title says AOEhub once", () => {
  for (const l of ["en", "zh-CN", "zh-TW"]) {
    const title = fm(read(`content/policies/contact.${l}.md`)).title;
    const tab = policyTabTitle(title);
    assert.equal((tab.match(/AOEhub/g) ?? []).length, 1, tab);
  }
});
