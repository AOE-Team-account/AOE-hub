import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { registerHooks, createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import { loadWithStubs } from "./server-stub-loader.mjs";

const require = createRequire(import.meta.url);
loadWithStubs({});
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "next/server") return { url: pathToFileURL(require.resolve("next/server.js")).href, shortCircuit: true };
    return next(spec, ctx);
  },
});

const { proxy } = await import(new URL("../../src/proxy.ts", import.meta.url).href);
const { OLD_AOE_AI_PATHS, oldAoeAiRedirectTarget } = await import(new URL("../../src/lib/hosting-redirects.ts", import.meta.url).href);
const { NextRequest } = require("next/server.js");

delete process.env.SITE_PRIVATE;
process.env.ORIGIN_LOCK_SECRET = "test-lock-secret-value";
globalThis.fetch = async () => { throw new Error("Redirect tests must not use the network"); };

const expected = [
  ["/zh2", "/"],
  ["/AOE话题", "/experience"],
  ["/zh2/AOE話題", "/experience"],
  ["/AOE话题/创造力与亲密关系", "/experience"],
  ["/zh2/AOE話題/創造力與親密關係", "/experience"],
  ["/AOE话题/英语学习的思考", "/experience"],
  ["/zh2/AOE話題/英語學習的思考", "/experience"],
  ["/AOE话题/AOE目标", "/policy/about"],
  ["/zh2/AOE話題/AOE目標", "/policy/about"],
  ["/AOE的资源", "/files"],
  ["/zh2/AOE資源", "/files"],
  ["/联系AOE", "/policy/contact"],
  ["/zh2/聯絡AOE", "/policy/contact"],
  ["/AOE歌曲", "/files"],
  ["/zh2/AOE歌曲", "/files"],
  ["/AOE起始阶段", "/policy/about"],
  ["/zh2/AOE起始階段", "/policy/about"],
  ["/AOEName", "/policy/about"],
  ["/zh2/AOEName", "/policy/about"],
];

function request(pathname, host = "aoe.ai", allowed = true) {
  const headers = { host };
  if (allowed) headers["x-aoe-origin-secret"] = "test-lock-secret-value";
  return new NextRequest("http://localhost:3000" + pathname, { headers });
}

test("every listed old aoe.ai page has its expected mapping", () => {
  assert.deepEqual(OLD_AOE_AI_PATHS.map((pair) => [...pair]), expected);
});

test("old pages redirect raw Unicode, encoded and trailing-slash paths", async () => {
  for (const [from, to] of expected) {
    const encoded = "/" + encodeURIComponent(from.slice(1));
    const lower = encoded.replace(/%[0-9A-F]{2}/g, (c) => c.toLowerCase());
    for (const base of [from, encoded, lower]) {
      for (const slash of ["", "/", "//"]) {
        const variant = base + slash;
        assert.equal(oldAoeAiRedirectTarget(variant), to, variant);
        for (const host of ["aoe.ai", "www.aoe.ai"]) {
          let res = await proxy(request(variant + "?ref=old&x=1", host));
          assert.equal(res.status, 301, host + variant);
          let location = new URL(res.headers.get("location"));
          if (host === "www.aoe.ai") {
            assert.equal(location.origin, "https://aoe.ai");
            res = await proxy(request(location.pathname + location.search, "aoe.ai"));
            assert.equal(res.status, 301, host + variant);
            location = new URL(res.headers.get("location"));
          }
          assert.equal(location.pathname + location.search, to + "?ref=old&x=1", host + variant);
          if (host === "aoe.ai") assert.equal(res.headers.get("x-robots-tag"), "noindex, nofollow, noarchive");
        }
      }
    }
  }
});

test("old redirects do not collide with real app routes or public files", () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const routes = [];
  function walk(dir, parts) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        const group = /^\(.*\)$/.test(entry.name);
        walk(path.join(dir, entry.name), group ? parts : [...parts, entry.name]);
      } else if (/^(page|route)\.(tsx?|jsx?)$/.test(entry.name)) {
        routes.push("/" + parts.join("/"));
      }
    }
  }
  walk(path.join(root, "src/app"), []);
  const topLevel = fs.readdirSync(path.join(root, "src/app")).map((n) => "/" + n);
  const publicFiles = fs.readdirSync(path.join(root, "public")).map((n) => "/" + n);
  for (const [from, to] of expected) {
    assert.equal(oldAoeAiRedirectTarget(to), null, "destination must not loop: " + to);
    assert.ok(![...routes, ...topLevel, ...publicFiles].includes(from), from + " collides");
    if (to.startsWith("/policy/")) {
      assert.ok(fs.existsSync(path.join(root, "content/policies", to.split("/")[2] + ".en.md")), to);
    } else {
      assert.ok(routes.includes(to) || to === "/", "missing destination " + to);
    }
  }
  for (const route of routes) assert.equal(oldAoeAiRedirectTarget(route), null, route);
});

test("unknown and malformed paths are left alone", () => {
  for (const p of ["/", "/experience", "/zh2/unknown", "/zh20", "/%E0%A4%A", "/%", "/__proto__", "/constructor", "/%252Fzh2"]) {
    assert.equal(oldAoeAiRedirectTarget(p), null, p);
  }
});

test("origin lock still runs before old-page redirects", async () => {
  const res = await proxy(request("/zh2", "aoe.ai", false));
  assert.equal(res.status, 403);
});
