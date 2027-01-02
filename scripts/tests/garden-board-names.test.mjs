import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkAppBoardNames, DEFAULT_DIR, LANGUAGES, validateString } from "../garden-i18n-check.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const json = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const snapshot = json(path.join(root, "scripts/tests/fixtures/app-board-names.json"));

test("garden board names match the app board tabs in every language", () => {
  const tabs = { board1: "tabs.experience", board2: "tabs.files", board3: "tabs.buzzora" };
  assert.deepEqual(Object.keys(snapshot.names).sort(), [...LANGUAGES].sort());
  for (const lang of LANGUAGES) {
    const dictionary = json(path.join(DEFAULT_DIR, lang + ".json"));
    assert.deepEqual(checkAppBoardNames(lang, dictionary), [], lang);
    for (const [key, tab] of Object.entries(tabs)) {
      const exception = snapshot.exceptions[lang]?.[key];
      if (exception) {
        assert.equal(exception.app, snapshot.names[lang][tab], lang + " " + key);
        assert.ok(snapshot.notes[lang], lang + " exception must be documented");
      }
      assert.equal(dictionary[key], exception ? exception.garden : snapshot.names[lang][tab], lang + " " + key);
      if (["en", "zh-CN", "zh-TW"].includes(lang)) {
        assert.equal(snapshot.names[lang][tab], json(path.join(root, "src/lib/i18n", lang + ".json"))[tab], lang + " " + tab);
      }
    }
  }
  assert.deepEqual(Object.keys(snapshot.exceptions), ["fi"], "Finnish is the only board-name exception");
  const german = json(path.join(DEFAULT_DIR, "de.json"));
  assert.match(checkAppBoardNames("de", { ...german, board1: "AOE Erfahrungs-Board" }).join(), /board1/);
  // Finnish keeps the corrected spelling until the live app typo is fixed.
  assert.equal(json(path.join(DEFAULT_DIR, "fi.json")).board1, "AOE-kokemusalusta");

  const korean = json(path.join(DEFAULT_DIR, "ko.json"));
  assert.match(checkAppBoardNames("ko", { ...korean, board1: "다른 게시판" }).join(), /board1/);
  const english = json(path.join(DEFAULT_DIR, "en.json"));
  assert.match(validateString("ar", "board3", "لوحة أخرى", english.board3).join(), /brand name missing or changed: Buzzora/);
  assert.match(validateString("fr", "board3", "Tableau autre", english.board3).join(), /brand name missing or changed: Buzzora/);
  for (const lang of ["zh-CN", "zh-TW"]) {
    const dictionary = json(path.join(DEFAULT_DIR, lang + ".json"));
    for (const key of Object.keys(english)) assert.ok(Object.hasOwn(dictionary, key), lang + " " + key);
    assert.equal(dictionary.pageTitle, english.pageTitle, lang);
  }
});
