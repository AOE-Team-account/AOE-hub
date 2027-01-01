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

const uuid = (n) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");

function feedSetup(pinNumbers) {
  const posts = Array.from({ length: 46 }, (_, i) => ({ id: uuid(i + 1), author_id: "author", title: "", body: "Post " + (i + 1), board: "experience", pinned: false, created_at: String(100 - i) }));
  const db = {
    experience_posts: posts,
    file_posts: [],
    comments: [],
    verified_pins: pinNumbers.map((n, i) => ({ user_id: "user" + i, item_id: uuid(n), board: "post", pinned_at: String(100 - i) })),
  };
  const client = {
    from(table) {
      let filters = [];
      let count = Infinity;
      let bounds = null;
      const q = {
        select() { return q; },
        eq(k, v) { filters.push((r) => r[k] === v); return q; },
        in(k, vs) { filters.push((r) => vs.includes(r[k])); return q; },
        not(k, op, value) {
          assert.equal(op, "in");
          const vs = value.slice(1, -1).split(",");
          filters.push((r) => !vs.includes(r[k]));
          return q;
        },
        order() { return q; },
        limit(n) { count = n; return q; },
        range(a, b) { bounds = [a, b]; return q; },
        then(resolve, reject) {
          let rows = (db[table] ?? []).filter((r) => filters.every((f) => f(r))).slice(0, count);
          if (bounds) rows = rows.slice(bounds[0], bounds[1] + 1);
          return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
        },
      };
      return q;
    },
  };
  const load = loader({
    react: { cache: (fn) => fn },
    "@/lib/supabase/server": { createClient: async () => client },
    "@/lib/supabase/service": { createServiceRoleClient: () => client },
    "@/lib/profile": { PUBLIC_PROFILE_COLUMNS: "", publicDisplayName() {}, userFromProfileRow() {} },
    "@/lib/html/sanitize": { cleanHtml: (s) => s },
    "./media": { mediaFor: async () => ({}) },
    "./comments": { nestComments() {} },
    "@/lib/data/users": { getUsersByIds: async () => ({}) },
  });
  return {
    db,
    data: load("src/lib/data/experience.ts"),
    pins: load("src/lib/data/pinned.ts"),
    api: load("src/app/api/experience/list/route.ts"),
  };
}

test("pinned posts shown at the top are excluded before paging the feed", async () => {
  const { db, data, pins } = feedSetup([1, 23, 46]);
  const excludeIds = await pins.shownPinnedPostIds();
  assert.deepEqual(excludeIds, [uuid(1), uuid(23), uuid(46)]);
  const seen = [];
  let offset = 0;
  for (;;) {
    const page = await data.listExperiencePostsPage({ limit: 20, offset, excludeIds });
    seen.push(...page.posts.map((p) => p.id));
    offset += page.posts.length;
    if (!page.hasMore) break;
    assert.equal(page.posts.length, 20);
  }
  assert.deepEqual(seen, db.experience_posts.map((p) => p.id).filter((id) => !excludeIds.includes(id)));
});

test("Show more keeps the same pinned exclusions after rotation and rejects invalid filters", async () => {
  const s = feedSetup([1, 10, 21, 30, 45]);
  const { picked } = await s.pins.loadVerifiedPins("post");
  const excludeIds = picked.map((p) => p.id);
  assert.equal(excludeIds.length, 3);
  const get = async (query) => s.api.GET({ url: "http://localhost/api/experience/list?" + query });

  const first = await s.data.listExperiencePostsPage({ limit: 20, offset: 0, excludeIds });
  // A changed pinned selection must not shift the following pages.
  s.db.verified_pins.splice(0, s.db.verified_pins.length, { user_id: "u", item_id: uuid(2), board: "post" });
  const rest = [];
  for (const offset of [20, 40]) {
    const r = await get("offset=" + offset + "&limit=20&exclude=" + excludeIds.join(","));
    assert.equal(r.status, 200);
    rest.push(...(await r.json()).posts);
  }
  const all = [...first.posts, ...rest].map((p) => p.id);
  assert.deepEqual(all, s.db.experience_posts.map((p) => p.id).filter((id) => !excludeIds.includes(id)));

  const fallback = await (await get("offset=0")).json();
  assert.equal(fallback.posts.some((p) => p.id === uuid(2)), false);
  const none = await (await get("offset=0&exclude=")).json();
  assert.equal(none.posts[0].id, uuid(1));
  assert.equal((await get("offset=0&exclude=bad),id.eq.1")).status, 400);
});

test("with no visible pinned posts, the whole feed remains available", async () => {
  const s = feedSetup([99]);
  assert.deepEqual(await s.pins.shownPinnedPostIds(), []);
  const page = await s.data.listExperiencePostsPage({ limit: 50, excludeIds: await s.pins.shownPinnedPostIds() });
  assert.equal(page.posts.length, 46);
});

test("initial feed excludes current pinned posts and still returns a full page", async () => {
  for (const pins of [[], [1], [1, 2, 3], [1, 10, 21, 30, 45]]) {
    const s = feedSetup(pins);
    const excluded = await s.pins.shownPinnedPostIds();
    const first = await s.data.listExperiencePostsPage({ limit: 20, offset: 0, excludeShownPins: true });
    const rest = await s.data.listExperiencePostsPage({ limit: 50, offset: 20, excludeIds: excluded });
    assert.equal(first.posts.length, 20);
    assert.equal(first.hasMore, true);
    assert.deepEqual([...first.posts, ...rest.posts].map((p) => p.id), s.db.experience_posts.map((p) => p.id).filter((id) => !excluded.includes(id)));
  }
});

test("the board page and Show more pass the same pinned selection", () => {
  const page = fs.readFileSync(path.join(root, "src/app/experience/page.tsx"), "utf8");
  const client = fs.readFileSync(path.join(root, "src/app/experience/ExperienceBoardClient.tsx"), "utf8");
  assert.match(page, /excludeShownPins: true/);
  assert.match(page, /pinnedIds=\{pinnedIds\}/);
  assert.match(client, /&exclude=\$\{encodeURIComponent\(pinnedIds\.join\(","\)\)\}/);
});
