import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const root = new URL("../../", import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), "utf8");

function render(lang, events) {
  const d = JSON.parse(read("src/lib/i18n/" + lang + ".json"));
  let state = 0;
  const initial = {
    2: { user_id: "user-1", user_name: "Test member", account_status: "active" },
    3: { warnings: null, events },
  };
  const mocks = {
    react: {
      ...React,
      useState: (value) => {
        const i = state++;
        return [i in initial ? initial[i] : value, () => {}];
      },
    },
    "@/lib/supabase/client": { createClient: () => { throw new Error("Unexpected database call"); } },
    "@/contexts/LanguageContext": {
      useLanguage: () => ({
        lang,
        t: (key, params = {}) => String(d[key]).replace(/\{(\w+)\}/g, (_, k) => String(params[k] ?? "")),
      }),
    },
    "@/lib/i18n/reasons": { reasonText: (_t, code, fallback) => fallback ?? code },
  };
  const js = ts.transpileModule(read("src/components/review/ModerationHistoryCard.tsx"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2017, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const mod = { exports: {} };
  new Function("require", "module", "exports", js)((id) => id in mocks ? mocks[id] : require(id), mod, mod.exports);
  return renderToStaticMarkup(React.createElement(mod.exports.ModerationHistoryCard));
}

const notes = (html) => [...html.matchAll(/<div class="tiny">([^<]*)<\/div>/g)].map((m) => m[1]);

test("moderation history hides notes that repeat the heading in every language", () => {
  for (const lang of ["en", "zh-CN", "zh-TW"]) {
    const d = JSON.parse(read("src/lib/i18n/" + lang + ".json"));
    const cleared = d["creator.action.restrictionCleared"];
    const html = render(lang, [{ kind: "history", action: "restriction-cleared", at: null, note: "restriction cleared on unsuspend" }]);
    assert.equal(html.split(cleared).length - 1, 1, lang);
    assert.deepEqual(notes(html), []);

    const duplicate = render(lang, [
      { kind: "history", action: "suspend", at: null, note: "  " + d["creator.action.suspend"].toUpperCase().replace(/ /g, "   ") + ".  " },
      { kind: "restriction", action: "restriction", at: null, status: "ended", note: d["modHistory.restriction"] + " · " + d["modHistory.ended"] },
    ]);
    assert.deepEqual(notes(duplicate), [], lang);
  }
});

test("moderation history keeps notes that add different information", () => {
  const d = JSON.parse(read("src/lib/i18n/en.json"));
  const html = render("en", [
    { kind: "restriction", action: "restriction", at: null, status: "ended", note: "restriction cleared on unsuspend" },
    { kind: "history", action: "restriction-cleared", at: null, note: "Welcome back" },
  ]);
  assert.deepEqual(notes(html), [d["creator.action.restrictionCleared"], "Welcome back"]);
});
