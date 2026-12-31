import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const root = new URL("../../", import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), "utf8");
const tables = Object.fromEntries(["en", "zh-CN", "zh-TW"].map((l) => [l, JSON.parse(read("src/lib/i18n/" + l + ".json"))]));

function compile(source) {
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2017 },
  }).outputText;
  const exports = {};
  new Function("exports", js)(exports);
  return exports;
}

// Render the actual file detail page with its data sources and child components stubbed.
async function render({ viewerId = null, assets, lang = "en" }) {
  const source = read("src/app/files/[fileId]/page.tsx");
  const ast = ts.createSourceFile("page.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const body = source.split("");
  const globals = {};
  for (const st of ast.statements) {
    if (!ts.isImportDeclaration(st)) continue;
    const c = st.importClause;
    if (c?.name) globals[c.name.text] = c.name.text;
    if (c?.namedBindings && ts.isNamedImports(c.namedBindings)) {
      for (const e of c.namedBindings.elements) globals[e.name.text] = () => null;
    }
    for (let i = st.getStart(ast); i < st.end; i++) if (body[i] !== "\n") body[i] = " ";
  }
  const file = { id: "file-123", title: "Video", description: "", views: 0, authorId: "author", assets };
  const safe = compile(read("src/lib/safe-return-path.ts"));
  const video = compile(read("src/lib/video-type.ts"));
  const display = compile(read("src/lib/files/asset-display.ts"));
  Object.assign(globals, {
    React: { createElement: (type, props, ...children) => ({ type, props: { ...(props || {}), children } }), Fragment: "fragment" },
    getServerT: async () => ({ lang, t: (k) => tables[lang][k] ?? k }),
    loadFilePost: async () => file,
    notFound: () => { throw new Error("not found"); },
    getUserById: async () => null,
    listFileComments: async () => [],
    listFilePostUpdates: async () => [],
    createClient: async () => ({}),
    getViewerId: async () => viewerId,
    after: () => {},
    getNotices: async () => ({}),
    flattenCommentIds: () => [],
    getUserLiked: async () => false,
    hasPendingMedia: async () => false,
    getCachedTranslations: async () => ({}),
    sortAssetsForDisplay: display.sortAssetsForDisplay,
    assetTypeName: display.assetTypeName,
    videoTypeFor: video.videoTypeFor,
    loginUrlWithReturn: safe.loginUrlWithReturn,
    canPreview: () => false,
    isLinkOnly: () => false,
    isLinksOnlyPost: () => false,
    pluralKey: (_n, _one, many) => many,
    DEFAULT_LICENCE: "cc-by-nc-4.0",
    LICENCE_KEY: { "cc-by-nc-4.0": "upload.licence.ccByNc" },
    LICENCE_URL: {},
    CONTACT_EMAIL: null,
  });
  for (const s of ast.statements) {
    const bindings = ts.isImportDeclaration(s) && s.importClause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings)) {
      for (const e of bindings.elements) {
        const n = e.name.text;
        if (/^[A-Z][a-z]/.test(n) && !["DEFAULT_LICENCE"].includes(n) && typeof globals[n] === "function") globals[n] = n;
      }
    }
  }
  const exports = {};
  const js = ts.transpileModule(body.join(""), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2017, jsx: ts.JsxEmit.React },
  }).outputText;
  new Function("exports", ...Object.keys(globals), js)(exports, ...Object.values(globals));
  const tree = await exports.default({ params: Promise.resolve({ fileId: file.id }) });
  const nodes = [];
  const walk = (n) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (n && typeof n === "object" && n.props) {
      nodes.push(n);
      walk(n.props.children);
    }
  };
  walk(tree);
  return { nodes, safe };
}

const video = (scanStatus = "clean") => ({ id: "video-1", label: "clip.mp4", mimeType: "video/mp4", downloads: 0, scanStatus });
const links = (nodes) => nodes.filter((n) => n.type === "a" && String(n.props.href).startsWith("/login"));

test("signed-out viewers get a translated sign-in link back to this file instead of a video player", async () => {
  for (const lang of ["en", "zh-CN", "zh-TW"]) {
    const { nodes, safe } = await render({ assets: [video()], lang });
    assert.equal(nodes.filter((n) => n.type === "video").length, 0);
    const found = links(nodes);
    assert.equal(found.length, 1);
    assert.equal(found[0].props.href, "/login?next=" + encodeURIComponent("/files/file-123"));
    assert.equal(safe.safeReturnPath(decodeURIComponent(found[0].props.href.split("next=")[1])), "/files/file-123");
    assert.equal(found[0].props.children[0], tables[lang]["file.signInToWatchVideo"]);
    assert.equal(nodes.filter((n) => n.type === "DownloadButton").length, 1);
  }
  assert.match(tables["zh-TW"]["file.signInToWatchVideo"], /您/);
});

test("signed-in viewers get the video player, and unscanned videos stay hidden", async () => {
  const signed = await render({ viewerId: "member", assets: [video()] });
  const players = signed.nodes.filter((n) => n.type === "video");
  assert.equal(players.length, 1);
  assert.equal(players[0].props.src, "/api/video/video-1");
  assert.equal(links(signed.nodes).length, 0);

  for (const viewerId of [null, "member"]) {
    for (const assets of [[video("pending")], [video("flagged")], [video("error")], [{ id: "txt", label: "notes.txt", mimeType: "text/plain", downloads: 0, scanStatus: "clean" }]]) {
      const { nodes } = await render({ viewerId, assets });
      assert.equal(nodes.filter((n) => n.type === "video").length, 0);
      assert.equal(links(nodes).length, 0);
    }
  }
});
