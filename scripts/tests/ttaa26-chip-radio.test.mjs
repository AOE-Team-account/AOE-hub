import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const read = (p) => fs.readFileSync(new URL("../../" + p, import.meta.url), "utf8");

test("onboarding Q1 and Q3 expose the chosen answer as a radio group", () => {
  const chip = read("src/components/ui/ChipRow.tsx");
  assert.match(chip, /role=\{radio \? "radiogroup" : undefined\}/);
  assert.match(chip, /role=\{radio \? "radio" : undefined\}/);
  assert.match(chip, /aria-checked=\{radio \? opt\.value === value : undefined\}/);
  const page = read("src/app/onboarding/page.tsx");
  assert.match(page, /<ChipRow radio ariaLabel=\{t\("onboarding\.q1"\)\}/);
  assert.match(page, /<ChipRow radio ariaLabel=\{t\("onboarding\.q3"\)\}/);
});

test("other ChipRow users keep plain buttons", () => {
  for (const f of ["src/app/experience/ExperienceBoardClient.tsx", "src/app/files/FileBoardClient.tsx", "src/app/buzzora/BuzzoraBoardClient.tsx", "src/app/files/new/page.tsx"]) {
    assert.doesNotMatch(read(f), /<ChipRow radio/, f);
  }
});
