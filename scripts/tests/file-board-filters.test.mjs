import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

test("FileBoardClient removes Filter by type and renders only the single section chip row", () => {
  const src = read("src/app/files/FileBoardClient.tsx");
  assert.ok(!src.includes("files.filterByType"), "files.filterByType label should be removed");
  assert.ok(!src.includes("MEDIA_TYPE_OPTION_KEYS"), "MEDIA_TYPE_OPTION_KEYS should be removed");
  const chipRows = src.match(/<ChipRow\b/g) ?? [];
  assert.equal(chipRows.length, 1, "FileBoardClient should render only one ChipRow");
});

test("Code / Skill shortcut chip sits right after Apps and reuses files.media.codeSkill", () => {
  const src = read("src/lib/files/board-filter.ts");
  const values = [...src.matchAll(/\{\s*value:\s*"([^"]+)",\s*key:\s*"([^"]+)"\s*\}/g)].map((m) => ({
    value: m[1],
    key: m[2],
  }));
  const appsIdx = values.findIndex((v) => v.value === "apps");
  const codeSkillIdx = values.findIndex((v) => v.value === "code-skill");
  const otherIdx = values.findIndex((v) => v.value === "other");
  assert.ok(appsIdx >= 0, "apps chip must exist");
  assert.equal(codeSkillIdx, appsIdx + 1, "code-skill chip must sit right after apps");
  assert.equal(otherIdx, codeSkillIdx + 1, "other chip must follow code-skill");
  assert.equal(values[codeSkillIdx].key, "files.media.codeSkill");

  const en = JSON.parse(read("src/lib/i18n/en.json"));
  const zhCN = JSON.parse(read("src/lib/i18n/zh-CN.json"));
  const zhTW = JSON.parse(read("src/lib/i18n/zh-TW.json"));
  assert.equal(en["files.media.codeSkill"], "Code / Skill");
  assert.equal(zhCN["files.media.codeSkill"], "代码 / 技能包");
  assert.equal(zhTW["files.media.codeSkill"], "程式碼 / 技能包");
});

test("matchesFileBoardFilter matches code and skill media types regardless of section", async () => {
  const mod = await import(path.join(root, "src/lib/files/board-filter.ts"));
  const samples = [
    { section: "apps", mediaType: "code", title: "Python script", description: "Helper" },
    { section: "curriculum", mediaType: "skill", title: "Study skill", description: "Prompt pack" },
    { section: "apps", mediaType: "app", title: "Math app", description: "Interactive" },
    { section: "books", mediaType: "document", title: "Reading guide", description: "PDF" },
  ];

  const codeSkill = samples.filter((f) => mod.matchesFileBoardFilter(f, "code-skill"));
  assert.deepEqual(codeSkill.map((f) => f.title), ["Python script", "Study skill"]);

  const apps = samples.filter((f) => mod.matchesFileBoardFilter(f, "apps"));
  assert.deepEqual(apps.map((f) => f.title), ["Python script", "Math app"]);

  const all = samples.filter((f) => mod.matchesFileBoardFilter(f, "all"));
  assert.equal(all.length, 4);

  const searched = samples.filter((f) => mod.matchesFileBoardFilter(f, "code-skill", "prompt"));
  assert.deepEqual(searched.map((f) => f.title), ["Study skill"]);
});
