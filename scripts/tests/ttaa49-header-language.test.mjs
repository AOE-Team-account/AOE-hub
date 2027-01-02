
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const require = createRequire(import.meta.url);
const ts = require("typescript");

function setup(initial = "en") {
  const states = [];
  let cursor = 0;
  let lang = initial;
  const changes = [];
  const calls = [];
  const languages = ["en", "zh-CN", "zh-TW", "ar", "da", "nl", "fi", "fr", "de", "el", "he", "it", "ja", "ko", "nb", "pl", "pt", "es", "sv"]
    .map((code) => ({ code, label: code, source: "reviewed" }));
  const react = {
    Fragment: "fragment",
    useState(value) {
      const i = cursor++;
      if (!(i in states)) states[i] = value;
      return [states[i], (next) => { states[i] = typeof next === "function" ? next(states[i]) : next; }];
    },
    useRef(value) {
      const i = cursor++;
      if (!(i in states)) states[i] = { current: value };
      return states[i];
    },
  };
  const jsx = (type, props) => ({ type, props: props ?? {} });
  const Modal = () => null;
  const modules = {
    react,
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "fragment" },
    "@/contexts/LanguageContext": {
      useLanguage: () => ({
        lang, languages, t: (key) => key, refreshLanguages: async () => {},
        setLang: (next) => { changes.push(next); lang = next; },
      }),
    },
    "@/components/ui/Modal": { Modal },
    "@/components/ui/Button": { Button: "button" },
    "@/lib/i18n/friendly-error": { friendlyError: () => "error" },
  };
  const source = fs.readFileSync(path.join(root, "src/components/ui/LanguageSelect.tsx"), "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(output, {
    exports: mod.exports, module: mod,
    require(name) {
      if (Object.hasOwn(modules, name)) return modules[name];
      throw new Error("Unexpected import: " + name);
    },
    fetch: (...args) => { calls.push(args); throw new Error("Unexpected network request"); },
  });
  function find(node, predicate) {
    if (!node || typeof node !== "object") return null;
    if (Array.isArray(node)) {
      for (const child of node) {
        const found = find(child, predicate);
        if (found) return found;
      }
      return null;
    }
    if (predicate(node)) return node;
    return find(node.props?.children, predicate);
  }
  function render() {
    cursor = 0;
    const tree = mod.exports.LanguageSelect({});
    return {
      select: find(tree, (n) => n.type === "select"),
      modal: find(tree, (n) => n.type === Modal),
    };
  }
  function choose(value) {
    const element = { value };
    render().select.props.onChange({ target: element, currentTarget: element });
    return element;
  }
  return { render, choose, changes, calls, languages };
}

test("choosing Finnish or any other existing language never opens Add a language", () => {
  const app = setup();
  assert.equal(app.render().modal.props.open, false);
  for (const { code } of app.languages) {
    app.choose(code);
    const view = app.render();
    assert.equal(view.select.props.value, code);
    assert.equal(view.modal.props.open, false, code);
  }
  app.choose("fi");
  assert.equal(app.render().select.props.value, "fi");
  assert.equal(app.render().modal.props.open, false);
  assert.deepEqual(app.changes, [...app.languages.map((l) => l.code), "fi"]);
  assert.deepEqual(app.calls, []);
});

test("only the explicit Add another language option opens the dialog", () => {
  const app = setup("fi");
  const unchanged = app.changes.length;
  const selected = app.choose("__add__");
  assert.equal(app.render().modal.props.open, true);
  assert.equal(selected.value, "fi");
  assert.equal(app.changes.length, unchanged);
  app.render().modal.props.onClose();
  assert.equal(app.render().modal.props.open, false);

  for (const value of ["", "Finnish", "unknown-language"]) {
    const element = app.choose(value);
    assert.equal(app.render().modal.props.open, false);
    assert.equal(element.value, "fi");
  }
  assert.equal(app.changes.length, unchanged);
  assert.deepEqual(app.calls, []);
});

test("garden header keeps separated, wrapping language and account controls", () => {
  const css = fs.readFileSync(path.join(root, "public/garden/style.css"), "utf8");
  const section = css.slice(css.indexOf("/* Keep the language selector clearly separated"));
  assert.match(section, /html \.site-header \.header-controls \{\s*display: flex;\s*flex-wrap: wrap;\s*align-items: center;\s*gap: 12px;/);
  assert.match(section, /@media \(max-width: 414px\)/);
});
