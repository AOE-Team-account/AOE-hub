import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { checkDirectory, DEFAULT_DIR, validateDictionary, validateString, NEW_LANGUAGES } from "../garden-i18n-check.mjs";
import { importTranslations, parsePaste } from "../garden-i18n-import.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const json = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const english = json(path.join(DEFAULT_DIR, "en.json"));
const fence = String.fromCharCode(96).repeat(3);

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "garden-i18n-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "en.json"), JSON.stringify(english));
  return dir;
}
const reasons = (errors) => errors.map((e) => e.reason).join("\n");

test("garden English dictionary covers every keyed text and accessible label", () => {
  assert.deepEqual(checkDirectory().errors, []);
  assert.equal(NEW_LANGUAGES.length, 16);
  const html = fs.readFileSync(path.join(root, "public/garden/index.html"), "utf8");
  for (const m of html.matchAll(/\bdata-(?:copy|label)="([^"]+)"/g)) {
    assert.ok(Object.hasOwn(english, m[1]), m[1]);
  }
  const site = fs.readFileSync(path.join(root, "public/garden/site.js"), "utf8");
  assert.doesNotMatch(site, /\.innerHTML\s*=|\.insertAdjacentHTML\s*\(/);
});

test("garden checker rejects unknown keys, extra files and invalid values", (t) => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, "fr.json"), JSON.stringify({ skip: "Aller au contenu", unknown: "Bonjour", login: 4, copyright: "版权表单" }));
  fs.writeFileSync(path.join(dir, "xx.json"), "{}");
  const out = checkDirectory(dir).errors.join("\n");
  assert.match(out, /fr\.json: unknown: unknown key/);
  assert.match(out, /fr\.json: copyright: unknown key/);
  assert.match(out, /fr\.json: login: translation must be/);
  assert.match(out, /xx\.json: unknown language/);
  fs.writeFileSync(path.join(dir, "fr.json"), "not json");
  assert.match(checkDirectory(dir).errors.join("\n"), /fr\.json:/);
});

test("garden checker validates placeholders, markup, glossary, length and language", () => {
  const source = { greeting: "Welcome to AOE Hub, {name}. <b>Buzzora</b>" };
  assert.deepEqual(validateDictionary("fr", { greeting: "Bienvenue sur AOE Hub, {name}. <b>Buzzora</b>" }, source), []);
  const bad = reasons(validateDictionary("fr", { greeting: "Bienvenue sur le site, {user}. BuzzoraAOE" }, source));
  assert.match(bad, /placeholders changed/);
  assert.match(bad, /markup changed/);
  assert.match(bad, /brand name missing or changed: AOE Hub/);

  assert.match(validateString("fr", "skip", "Aller au contenu ".repeat(10), english.skip).join(), /too long/);
  assert.match(validateString("zh-TW", "skip", "請您跳到主要內容", english.skip).join(), /您/);
  assert.match(validateString("ja", "board1", "AOE 経験ボード", english.board1).join(), /AOE 体験ボード/);
  assert.deepEqual(validateString("ja", "board1", "AOE 体験ボード", english.board1), []);
  assert.match(validateString("he", "skip", "تخطي إلى المحتوى", english.skip).join(), /Hebrew/);
  assert.match(validateString("ar", "skip", "דלג לתוכן", english.skip).join(), /Arabic/);
  assert.match(validateString("fr", "marketingTitle", english.marketingTitle, english.marketingTitle).join(), /English source/);
  assert.deepEqual(validateString("ar", "buzzNav", "Buzzora", english.buzzNav), []);
  assert.deepEqual(validateString("he", "skip", "דלג לתוכן", english.skip), []);
});

test("garden importer reads Slack-formatted pastes containing several objects", () => {
  const paste = [
    "“Here are the translations”",
    fence + "json",
    '{"fr":{"skip":"Aller au contenu"}}',
    fence,
    fence,
    '{"he":{"skip":"דלג לתוכן"}}',
    fence,
    '“{"ja":{"board1":"AOE 体験ボード"}}”',
    '{“de”:{“skip”:“Zum Inhalt springen”}}',
  ].join("\n");
  const parsed = parsePaste(paste);
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.objects.map((o) => Object.keys(o)[0]), ["fr", "he", "ja", "de"]);
  const inner = parsePaste(JSON.stringify({ fr: { quoteLine: "« “Apprendre”, c’est vivre. »" } }));
  assert.equal(inner.objects[0].fr.quoteLine, "« “Apprendre”, c’est vivre. »");
});

test("garden importer merges passing strings, preserves existing ones and supports dry runs", (t) => {
  const dir = fixture(t);
  const file = path.join(dir, "fr.json");
  fs.writeFileSync(file, JSON.stringify({ login: "Connexion", skip: "Passer au contenu" }));
  const before = fs.readFileSync(file, "utf8");
  const input = JSON.stringify({
    fr: {
      skip: "Aller au contenu principal",
      login: "",
      carouselTitle: "Découvrir notre site",
      extra: "Bonjour",
    },
    de: { skip: "Zum Inhalt springen" },
    en: { skip: "Changed" },
    "../evil": { skip: "Bonjour" },
  });

  const dry = importTranslations(input, { dir, dryRun: true });
  assert.equal(fs.readFileSync(file, "utf8"), before);
  assert.equal(fs.existsSync(path.join(dir, "de.json")), false);
  assert.equal(dry.summary[0].accepted, 1);

  const result = importTranslations(input, { dir });
  assert.deepEqual(json(file), { skip: "Aller au contenu principal", login: "Connexion" });
  assert.deepEqual(json(path.join(dir, "de.json")), { skip: "Zum Inhalt springen" });
  assert.deepEqual(json(path.join(dir, "en.json")), english);
  assert.deepEqual(fs.readdirSync(dir).sort(), ["de.json", "en.json", "fr.json"]);
  const failed = result.failures.map((f) => f.language + ":" + f.key);
  for (const key of ["fr:login", "fr:carouselTitle", "fr:extra", "en:(language)", "../evil:(language)"]) {
    assert.ok(failed.includes(key), key);
  }
  assert.deepEqual(checkDirectory(dir).errors, []);
});

test("garden importer reports malformed input and still imports later complete objects", (t) => {
  const dir = fixture(t);
  const input = '{"fr":{"skip":"Aller au contenu",}}\n{"de":{"skip":"Zum Inhalt springen"}}';
  const result = importTranslations(input, { dir });
  assert.equal(result.failures.length, 1);
  assert.deepEqual(json(path.join(dir, "de.json")), { skip: "Zum Inhalt springen" });
  assert.equal(fs.existsSync(path.join(dir, "fr.json")), false);
  assert.match(parsePaste("nothing here").errors[0].reason, /no JSON objects/);
  assert.match(parsePaste('{"fr":{"skip":').errors[0].reason, /incomplete/);
});

test("garden importer command line reads a file or standard input", (t) => {
  const dir = fixture(t);
  const script = path.join(root, "scripts/garden-i18n-import.mjs");
  const file = path.join(dir, "paste.txt");
  fs.writeFileSync(file, '{"fr":{"skip":"Aller au contenu"}}');
  const a = spawnSync(process.execPath, [script, "--dry-run", file], { encoding: "utf8" });
  assert.equal(a.status, 0, a.stderr);
  assert.match(a.stdout, /Dry run/);
  assert.match(a.stdout, /fr: 1 accepted/);
  const b = spawnSync(process.execPath, [script, "--dry-run"], { input: '{"fr":{"unknown":"Bonjour"}}', encoding: "utf8" });
  assert.equal(b.status, 1);
  assert.match(b.stdout, /FAIL fr unknown: unknown key/);
  const source = fs.readFileSync(script, "utf8");
  assert.doesNotMatch(source, /\bfetch\s*\(|node:(?:https?|net|tls|dgram)/);
});

test("garden checker accepts brand titles and inflected brands but rejects English board names", () => {
  for (const lang of NEW_LANGUAGES) {
    assert.deepEqual(validateString(lang, "pageTitle", "AOEhub · 始終教育", english.pageTitle), [], lang);
  }
  assert.notDeepEqual(validateString("da", "pageTitle", "AOEhub · 始終教育 mere", english.pageTitle), []);

  assert.deepEqual(validateString("fi", "carouselTitle", "Tutki AOEhubissa", english.carouselTitle), []);
  assert.deepEqual(validateString("da", "carouselTitle", "Udforsk AOEhubs", english.carouselTitle), []);
  assert.match(validateString("fi", "carouselTitle", "Tutki AOEhubXYZ", english.carouselTitle).join(), /brand name missing/);
  assert.match(validateString("fr", "carouselTitle", "Découvrir AOEhubissa", english.carouselTitle).join(), /brand name missing/);

  assert.match(validateString("da", "board3", "Buzzora Board", english.board3).join(), /English word Board/);
  assert.match(validateString("nl", "exploreBuzz", "Verken het Buzzora Board", english.exploreBuzz).join(), /English word Board/);
  assert.deepEqual(validateString("da", "board3", "Buzzora-tavle", english.board3), []);

  assert.deepEqual(validateString("fr", "filesTitle", "Des connaissances qui valent la peine d'être partagées.", english.filesTitle), []);
  assert.match(validateString("fr", "filesTitle", "Des connaissances qui valent la peine d'être partagées avec tous vos amis.", english.filesTitle).join(), /too long/);

  for (const lang of NEW_LANGUAGES) {
    const dictionary = json(path.join(DEFAULT_DIR, lang + ".json"));
    assert.deepEqual(Object.keys(dictionary).sort(), Object.keys(english).sort(), lang);
  }
});
