import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const read = (p) => fs.readFileSync(new URL("../../" + p, import.meta.url), "utf8");

function load(path, deps, globals = {}) {
  const js = ts.transpileModule(read(path), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2017, jsx: ts.JsxEmit.React },
  }).outputText;
  const exports = {};
  const req = (name) => {
    if (name in deps) return deps[name];
    throw new Error("Unexpected import: " + name);
  };
  new Function("require", "exports", "module", ...Object.keys(globals), js)(
    req, exports, { exports }, ...Object.values(globals)
  );
  return exports;
}

const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const picture = (name) => ({ file: new File(["x"], name + ".png", { type: "image/png" }), placement: "center" });

function mockTime(t) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
}

function client(fetch) {
  return load("src/lib/media-client.ts", {}, { fetch });
}

test("a hung picture upload stops after one 60 second budget without retrying", async (t) => {
  mockTime(t);
  let calls = 0;
  let signal;
  const { uploadPreviewsDetailed } = client((_url, opts) => {
    calls++;
    signal = opts.signal;
    return new Promise(() => {});
  });
  const item = picture("hung");
  let result;
  const pending = uploadPreviewsDetailed("experience", "post", [item]).then((r) => { result = r; });
  await flush();
  t.mock.timers.tick(59_999);
  await flush();
  assert.equal(result, undefined);
  t.mock.timers.tick(1);
  await pending;
  assert.deepEqual(result, { failed: 1, failedItems: [item] });
  assert.equal(signal.aborted, true);
  t.mock.timers.tick(60_000);
  await flush();
  assert.equal(calls, 1);
});

test("a retry after a transient error only gets the rest of the same budget", async (t) => {
  mockTime(t);
  let calls = 0;
  const { uploadPreviewsDetailed } = client(() => {
    calls++;
    if (calls === 1) {
      return new Promise((_resolve, reject) => setTimeout(() => reject(new TypeError("network")), 40_000));
    }
    return new Promise(() => {});
  });
  const item = picture("retry");
  let result;
  const pending = uploadPreviewsDetailed("experience", "post", [item]).then((r) => { result = r; });
  t.mock.timers.tick(40_000);
  await flush();
  t.mock.timers.tick(800);
  await flush();
  assert.equal(calls, 2);
  t.mock.timers.tick(19_199);
  await flush();
  assert.equal(result, undefined);
  t.mock.timers.tick(1);
  await pending;
  assert.deepEqual(result, { failed: 1, failedItems: [item] });
  assert.equal(calls, 2);
});

test("transient errors can recover on retry, and rejected uploads are not retried", async (t) => {
  mockTime(t);
  let calls = 0;
  const recovering = client(async () => {
    calls++;
    return { ok: calls === 2, status: calls === 1 ? 503 : 200 };
  });
  const pending = recovering.uploadPreviewsDetailed("experience", "post", [picture("ok")]);
  await flush();
  t.mock.timers.tick(800);
  assert.deepEqual(await pending, { failed: 0, failedItems: [] });
  assert.equal(calls, 2);

  let rejected = 0;
  const refusing = client(async () => { rejected++; return { ok: false, status: 400 }; });
  const item = picture("bad");
  assert.deepEqual(await refusing.uploadPreviewsDetailed("experience", "post", [item]), { failed: 1, failedItems: [item] });
  assert.equal(rejected, 1);

  let late = 0;
  const nearlyExpired = client(() => {
    late++;
    return new Promise((_resolve, reject) => setTimeout(() => reject(new TypeError("network")), 59_500));
  });
  const last = nearlyExpired.uploadPreviewsDetailed("experience", "post", [item]);
  t.mock.timers.tick(59_500);
  assert.deepEqual(await last, { failed: 1, failedItems: [item] });
  assert.equal(late, 1);
});

function experienceForm(upload) {
  const hooks = [];
  let cursor = 0;
  let posts = 0;
  const routes = [];
  const React = {
    createElement: (type, props, ...children) => ({ type, props: { ...(props || {}), children } }),
    Fragment: "fragment",
  };
  const source = read("src/app/experience/new/page.tsx");
  const ast = ts.createSourceFile("page.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const deps = {};
  for (const st of ast.statements) {
    if (!ts.isImportDeclaration(st) || st.importClause?.isTypeOnly) continue;
    const mod = {};
    const c = st.importClause;
    if (c?.name) mod.default = c.name.text;
    if (c?.namedBindings && ts.isNamedImports(c.namedBindings)) {
      for (const e of c.namedBindings.elements) mod[e.name.text] = e.name.text;
    }
    deps[st.moduleSpecifier.text] = mod;
  }
  deps.react = {
    useState(initial) {
      const i = cursor++;
      if (!(i in hooks)) hooks[i] = initial;
      return [hooks[i], (v) => { hooks[i] = typeof v === "function" ? v(hooks[i]) : v; }];
    },
    useRef(initial) {
      const i = cursor++;
      if (!(i in hooks)) hooks[i] = { current: initial };
      return hooks[i];
    },
  };
  deps["next/navigation"] = { useRouter: () => ({ push: (p) => routes.push(p) }) };
  deps["@/contexts/AuthContext"] = {
    useAuth: () => ({ user: { id: "user" }, hydrated: true }),
    useRequireAuthPage: () => true,
  };
  deps["@/contexts/LanguageContext"] = { useLanguage: () => ({ t: (k) => k }) };
  deps["@/lib/media"] = { MEDIA_LIMITS: { experienceImages: 4 } };
  deps["@/lib/media-client"] = { uploadPreviewsDetailed: upload };
  deps["@/lib/media-handoff"] = { rememberJustPostedPreviews: async () => {} };
  deps["@/components/profile/PinOnPost"] = { PinOnPostOption: "PinOnPostOption", pinAfterPost: async () => true, useCanPin: () => false };

  const Page = load("src/app/experience/new/page.tsx", deps, {
    React,
    window: { alert() {} },
    fetch: async () => {
      posts++;
      return { ok: true, json: async () => ({ id: "post-1" }) };
    },
  }).default;

  function nodes() {
    cursor = 0;
    const out = [];
    const walk = (n) => {
      if (Array.isArray(n)) return n.forEach(walk);
      if (n && typeof n === "object" && n.props) {
        out.push(n);
        walk(n.props.children);
      }
    };
    walk(Page());
    return out;
  }
  const find = (fn) => {
    const n = nodes().find(fn);
    assert.ok(n, "element exists");
    return n;
  };
  find((n) => n.type === "HtmlEditor").props.onChange("<p>Hello</p>", "Hello");
  find((n) => n.type === "Button" && n.props.children[0] === "upload.aware").props.onClick();
  return {
    routes,
    get posts() { return posts; },
    change(images) { find((n) => n.type === "PreviewPicker").props.onChange(images, []); },
    submit() { return find((n) => n.type === "Button" && n.props.variant === "primary").props.onClick(); },
  };
}

test("retry sends the current pictures after a partial failure without duplicating successful ones", async () => {
  const calls = [];
  let failNames = new Set(["b.png"]);
  const form = experienceForm(async (_type, postId, items) => {
    assert.equal(postId, "post-1");
    calls.push(items.map((i) => i.file.name + ":" + i.placement));
    const failedItems = items.filter((i) => failNames.has(i.file.name));
    return { failed: failedItems.length, failedItems };
  });
  const a = picture("a"), b = picture("b"), c = picture("c");
  form.change([a, b]);
  await form.submit();
  assert.deepEqual(calls[0], ["a.png:center", "b.png:center"]);

  // An unchanged retry sends only the failed picture.
  await form.submit();
  assert.deepEqual(calls[1], ["b.png:center"]);

  // Remove the failed picture and add another; the successful one stays as it is.
  form.change([{ ...a, placement: "left" }]);
  form.change([{ ...a, placement: "left" }, { ...c, placement: "right" }]);
  failNames = new Set(["c.png"]);
  await form.submit();
  assert.deepEqual(calls[2], ["c.png:right"]);

  // Change the failed picture's placement and add another picture.
  failNames = new Set();
  form.change([{ ...a, placement: "left" }, { ...c, placement: "left" }, b]);
  await form.submit();
  assert.deepEqual(calls[3], ["c.png:left", "b.png:center"]);
  assert.equal(form.posts, 1);
  assert.deepEqual(form.routes, ["/experience/post-1"]);
});

test("removing every failed picture finishes the saved post without uploading", async () => {
  const a = picture("a");
  const attempts = [];
  const f = experienceForm(async (_type, _id, items) => {
    attempts.push(items.map((i) => i.file.name));
    const failedItems = attempts.length === 1 ? [a] : [];
    return { failed: failedItems.length, failedItems };
  });
  f.change([a]);
  await f.submit();
  f.change([]);
  await f.submit();
  assert.deepEqual(attempts, [["a.png"]]);
  assert.equal(f.posts, 1);
  assert.deepEqual(f.routes, ["/experience/post-1"]);
});

test("a picture added while another upload is running is sent on retry", async () => {
  const a = picture("a"), b = picture("b");
  const attempts = [];
  let release;
  const form = experienceForm(async (_type, _id, items) => {
    attempts.push(items.map((i) => i.file.name));
    if (attempts.length === 1) await new Promise((r) => { release = r; });
    return { failed: 0, failedItems: [] };
  });
  form.change([a]);
  const first = form.submit();
  await flush();
  form.change([a, b]);
  release();
  await first;
  assert.deepEqual(form.routes, []);
  await form.submit();
  assert.deepEqual(attempts, [["a.png"], ["b.png"]]);
  assert.equal(form.posts, 1);
  assert.deepEqual(form.routes, ["/experience/post-1"]);
});
