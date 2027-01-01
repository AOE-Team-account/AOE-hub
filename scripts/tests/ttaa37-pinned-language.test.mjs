import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

// All database and AI calls below are stand-ins.
const require = createRequire(import.meta.url);
const ts = require("typescript");
const root = fileURLToPath(new URL("../../", import.meta.url));
const en = JSON.parse(fs.readFileSync(path.join(root, "src/lib/i18n/en.json"), "utf8"));

function loader(mocks = {}) {
  const cache = new Map();
  function resolve(base) {
    for (const c of [base, base + ".ts", base + ".tsx", base + ".json"]) {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
    }
    throw new Error("Cannot resolve " + base);
  }
  function load(rel) {
    const full = path.join(root, rel);
    if (cache.has(full)) return cache.get(full);
    if (full.endsWith(".json")) return JSON.parse(fs.readFileSync(full, "utf8"));
    const js = ts.transpileModule(fs.readFileSync(full, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true, jsx: ts.JsxEmit.ReactJSX }, fileName: full,
    }).outputText;
    const mod = { exports: {} };
    cache.set(full, mod.exports);
    new Function("require", "module", "exports", js)((id) => {
      if (Object.hasOwn(mocks, id)) return mocks[id];
      if (id === "server-only") return {};
      if (id.startsWith("@/")) return load(path.relative(root, resolve(path.join(root, "src", id.slice(2)))));
      if (id.startsWith("./") || id.startsWith("../")) return load(path.relative(root, resolve(path.resolve(path.dirname(full), id))));
      return require(id);
    }, mod, mod.exports);
    return mod.exports;
  }
  return load;
}

function hooks() {
  const slots = [];
  let index = 0;
  let effects = [];
  let contextValue;
  const same = (a, b) => a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const react = {
    createContext() { return { Provider: "Provider" }; },
    useContext() { return contextValue; },
    useState(init) {
      const i = index++;
      if (!(i in slots)) slots[i] = { value: typeof init === "function" ? init() : init };
      return [slots[i].value, (next) => { slots[i].value = typeof next === "function" ? next(slots[i].value) : next; }];
    },
    useRef(init) {
      const i = index++;
      if (!(i in slots)) slots[i] = { current: init };
      return slots[i];
    },
    useCallback(fn, deps) {
      const i = index++;
      if (!slots[i] || !same(slots[i].deps, deps)) slots[i] = { fn, deps };
      return slots[i].fn;
    },
    useMemo(fn, deps) {
      const i = index++;
      if (!slots[i] || !same(slots[i].deps, deps)) slots[i] = { value: fn(), deps };
      return slots[i].value;
    },
    useEffect(fn, deps) {
      const i = index++;
      if (!slots[i] || !same(slots[i].deps, deps)) {
        const old = slots[i];
        const slot = { deps };
        slots[i] = slot;
        effects.push(() => { old?.cleanup?.(); slot.cleanup = fn(); });
      }
    },
  };
  return {
    react,
    render(fn, props) {
      index = 0;
      const out = fn(props);
      const run = effects; effects = [];
      for (const e of run) e();
      return out;
    },
    unmount() { for (const s of slots) s?.cleanup?.(); },
  };
}
const stableRouter = { refresh() {} };
const jsx = (type, props) => ({ type, props: props ?? {} });
const jsxRuntime = { jsx, jsxs: jsx, Fragment: "Fragment" };
function textOf(n) {
  if (n == null || typeof n === "boolean") return "";
  if (Array.isArray(n)) return n.map(textOf).join("");
  if (typeof n !== "object") return String(n);
  return textOf(n.props?.children);
}
function lines(n, out = []) {
  if (!n || typeof n !== "object") return out;
  if (Array.isArray(n)) { for (const c of n) lines(c, out); return out; }
  if (n.props?.className && /pinned-(title|body)/.test(n.props.className)) out.push(textOf(n));
  else lines(n.props?.children, out);
  return out;
}
const tick = () => new Promise((r) => setTimeout(r, 0));

function pinnedSetup(props) {
  const h = hooks();
  const cache = new Map();
  const requests = [];
  let lang = "en";
  const idOf = (l, r) => l + ":" + r.field;
  const client = {
    peek: (l, r) => cache.get(idOf(l, r)),
    requestTranslation(l, r) {
      const hit = cache.get(idOf(l, r));
      if (hit) return Promise.resolve(hit);
      return new Promise((resolve) => requests.push({ lang: l, field: r.field, resolve: (value) => {
        const result = value ? { text: value, source: "zh-CN", status: "translated" } : { text: null, source: "zh-CN", status: "paused" };
        if (value) cache.set(idOf(l, r), result);
        resolve(result);
      } }));
    },
    toggleOriginal() {},
    useShowOriginal: () => false,
  };
  const load = loader({
    react: h.react,
    "react/jsx-runtime": jsxRuntime,
    "@/contexts/LanguageContext": { useLanguage: () => ({ lang, t: (k) => en[k] ?? k }) },
    "@/lib/i18n/content-client": client,
  });
  const { PinnedLines } = load("src/components/boards/PinnedLines.tsx");
  const switching = load("src/lib/i18n/language-switch.ts");
  return {
    requests, switching, cache,
    setLang(next) { lang = next; },
    render() { return lines(h.render(PinnedLines, { type: "experience-post", id: "p1", isFile: false, ...props })); },
    unmount() { h.unmount(); },
  };
}

test("missing pinned translations show the original, and partial translations keep the other field", async () => {
  for (const scenario of [
    { title: "家庭阅读", titleHe: null, bodyHe: null },
    { title: "家庭阅读", titleHe: "קריאה משפחתית", bodyHe: null },
    { title: "家庭阅读", titleHe: null, bodyHe: "אנחנו קוראים יחד כל ערב." },
    { title: "", titleHe: null, bodyHe: null },
  ]) {
    const s = pinnedSetup({ title: scenario.title, body: scenario.title ? "我们每天晚上一起读书。" : "## 家庭阅读\n我们每天晚上一起读书。" });
    s.setLang("he");
    s.render();
    for (const r of s.requests) r.resolve(r.field === "title" ? scenario.titleHe : scenario.bodyHe);
    await tick();
    const out = s.render();
    assert.equal(out.length, 2, JSON.stringify(out));
    assert.ok(out[0].includes(scenario.titleHe ?? "家庭阅读"), JSON.stringify(out));
    assert.ok(out[1].includes(scenario.bodyHe ?? "我们每天晚上一起读书"), JSON.stringify(out));
    s.unmount();
  }
});

test("pinned card never renders the previous language while the next language is loading", async () => {
  const s = pinnedSetup({ title: "", body: "## 家庭阅读\n我们每天晚上一起读书。" });
  s.setLang("ar");
  s.render();
  for (const r of s.requests) r.resolve("## القراءة العائلية\nنقرأ معًا كل مساء.");
  await tick();
  assert.match(s.render().join(" "), /القراءة/);

  s.setLang("he");
  const waiting = s.render().join(" ");
  assert.doesNotMatch(waiting, /القراءة/);
  assert.doesNotMatch(waiting, /家庭阅读|每天晚上/);
  assert.match(waiting, /Translating/i);

  const preload = s.switching.preloadLanguageSwitch("he");
  for (const r of s.requests.filter((r) => r.lang === "he")) r.resolve("## קריאה משפחתית\nאנחנו קוראים יחד כל ערב.");
  await preload;
  assert.match(s.render().join(" "), /קריאה משפחתית/);
  s.unmount();
  assert.equal(s.switching.hasLanguageSwitchLoaders(), false);
});

test("language provider waits for pinned content and UI strings before swapping", async () => {
  const saved = { window: globalThis.window, document: globalThis.document };
  globalThis.window = { localStorage: { setItem() {} } };
  globalThis.document = { documentElement: { lang: "en", dir: "ltr" }, cookie: "" };
  try {
    const h = hooks();
    const load = loader({
      react: h.react,
      "react/jsx-runtime": jsxRuntime,
      "next/navigation": { useRouter: () => stableRouter },
      "@/lib/i18n/language-choice": { markLanguageChosen() {} },
      "@/lib/i18n/strings": {
        EN_TABLE: {}, LANGUAGE_NAMES: {}, STATIC_LANGUAGES: ["en", "zh-CN"],
        isStaticLanguage: (l) => l === "en" || l === "zh-CN",
        loadStaticTable: async () => ({ hello: "你好" }),
        textDirection: (l) => l === "he" ? "rtl" : "ltr",
        translateKey: (table, key) => key,
      },
    });
    let release;
    const switching = load("src/lib/i18n/language-switch.ts");
    const off = switching.registerLanguageSwitchLoader(() => new Promise((r) => { release = r; }));
    const { LanguageProvider } = load("src/contexts/LanguageContext.tsx");
    const props = { children: null, initialLang: "en", initialLanguages: [{ code: "en", label: "English" }] };
    let tree = h.render(LanguageProvider, props);
    tree.props.value.setLang("zh-CN");
    await tick();
    tree = h.render(LanguageProvider, props);
    assert.equal(tree.props.value.lang, "en");
    assert.equal(tree.props.value.switching, true);
    release();
    await tick();
    tree = h.render(LanguageProvider, props);
    assert.equal(tree.props.value.lang, "zh-CN");

    // Returning to a language whose UI strings are cached still waits for the pinned card.
    tree.props.value.setLang("en");
    await tick();
    tree = h.render(LanguageProvider, props);
    assert.equal(tree.props.value.lang, "zh-CN");
    release();
    await tick();
    tree = h.render(LanguageProvider, props);
    assert.equal(tree.props.value.lang, "en");
    off();
    h.unmount();
  } finally {
    globalThis.window = saved.window;
    globalThis.document = saved.document;
  }
});

test("a slow or failed pinned translation does not prevent changing language", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const switching = loader()("src/lib/i18n/language-switch.ts");
  switching.registerLanguageSwitchLoader(() => Promise.reject(new Error("unavailable")));
  await switching.preloadLanguageSwitch("ar");
  switching.registerLanguageSwitchLoader(() => new Promise(() => {}));
  let done = false;
  const p = switching.preloadLanguageSwitch("he").then(() => { done = true; });
  t.mock.timers.tick(switching.CONTENT_SWITCH_WAIT_MS);
  await p;
  assert.equal(done, true);
});
