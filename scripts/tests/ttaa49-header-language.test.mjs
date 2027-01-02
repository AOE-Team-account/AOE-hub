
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
    useEffect() {},
    useLayoutEffect() {},
    useId: () => "test-language",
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
      select: find(tree, (n) => n.type === "button" && n.props.role === "combobox"),
      options: find(tree, (n) => n.type === "ul")?.props.children ?? [],
      heading: find(tree, (n) => n.props?.role === "heading"),
      modal: find(tree, (n) => n.type === Modal),
    };
  }
  function press(key) {
    render().select.props.onKeyDown({ key, preventDefault() {}, stopPropagation() {} });
  }
  function choose(value) {
    const index = value === "__add__" ? languages.length : languages.findIndex((l) => l.code === value);
    if (index >= 0) render().options[index].props.onClick();
    else {
      press(value || "Unidentified");
      press("Escape");
    }
    return { value: lang };
  }
  return { render, choose, press, changes, calls, languages };
}

function selected(app) {
  return app.render().options.find((o) => o.props["aria-selected"])?.props.children;
}

test("choosing Finnish or any other existing language never opens Add a language", () => {
  const app = setup();
  assert.equal(app.render().modal.props.open, false);
  for (const { code } of app.languages) {
    app.choose(code);
    const view = app.render();
    assert.equal(selected(app), code);
    assert.equal(view.modal.props.open, false, code);
  }
  app.choose("fi");
  assert.equal(selected(app), "fi");
  assert.equal(app.render().modal.props.open, false);
  const expected = [...app.languages.map((l) => l.code), "fi"];
  assert.deepEqual(app.changes, expected);
  assert.deepEqual(app.calls, []);
});

test("navigating the language menu never opens Add a language", () => {
  const app = setup("sv");
  for (const key of ["End", "ArrowDown", "PageDown", "+", "Escape", " ", "End", "Home", "End", "Escape"]) {
    app.press(key);
    assert.equal(app.render().modal.props.open, false, key);
  }
  assert.deepEqual(app.changes, []);
  assert.deepEqual(app.calls, []);
});

test("only the explicit Add another language option opens the dialog", () => {
  const app = setup("fi");
  const unchanged = app.changes.length;
  const selectedLanguage = app.choose("__add__");
  assert.equal(app.render().modal.props.open, true);
  assert.equal(selectedLanguage.value, "fi");
  assert.equal(app.changes.length, unchanged);
  assert.equal(app.render().modal.props.ariaLabelledBy, app.render().heading.props.id);
  app.render().modal.props.onClose();
  assert.equal(app.render().modal.props.open, false);

  for (const value of ["", "Finnish", "unknown-language"]) {
    const element = app.choose(value);
    assert.equal(app.render().modal.props.open, false);
    assert.equal(element.value, "fi");
  }
  assert.equal(app.changes.length, unchanged);
  assert.deepEqual(app.calls, []);

  for (const key of ["Enter", " "]) {
    app.press("End");
    assert.equal(app.render().modal.props.open, false);
    app.press(key);
    assert.equal(app.render().modal.props.open, true);
    app.render().modal.props.onClose();
  }
});

test("garden header keeps separated, wrapping language and account controls", () => {
  const css = fs.readFileSync(path.join(root, "public/garden/style.css"), "utf8");
  const section = css.slice(css.indexOf("/* Keep the language selector clearly separated"));
  assert.match(section, /html \.site-header \.header-controls \{\s*display: flex;\s*flex-wrap: wrap;\s*align-items: center;\s*gap: 12px;/);
  assert.match(section, /@media \(max-width: 414px\)/);
});
