import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks, createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { loadWithStubs } from "./server-stub-loader.mjs";

const require = createRequire(import.meta.url);
loadWithStubs({});
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "next/server") return { url: pathToFileURL(require.resolve("next/server.js")).href, shortCircuit: true };
    return next(spec, ctx);
  },
});

const { proxy, config } = await import(new URL("../../src/proxy.ts", import.meta.url).href);
const { wwwRedirectTarget } = await import(new URL("../../src/lib/hosting-redirects.ts", import.meta.url).href);
const { NextRequest } = require("next/server.js");

process.env.ORIGIN_LOCK_SECRET = "test-lock-secret-value";
globalThis.fetch = async () => { throw new Error("Redirect tests must not use the network"); };

function request(path, host = "www.aoe.ai", allowed = true) {
  const headers = { host };
  if (allowed) headers["x-aoe-origin-secret"] = "test-lock-secret-value";
  return new NextRequest("http://localhost:3000" + path, { headers });
}

test("www.aoe.ai redirects with 301 and keeps the path and query", async () => {
  for (const host of ["www.aoe.ai", "WWW.AOE.AI", "www.aoe.ai:443", "www.aoe.ai:3000"]) {
    for (const [path, expected] of [
      ["/", "https://aoe.ai/"],
      ["/experience?a=1&a=2&b=x%2Fy&c=", "https://aoe.ai/experience?a=1&a=2&b=x%2Fy&c="],
      ["/联系AOE/?q=a+b", "https://aoe.ai/%E8%81%94%E7%B3%BBAOE/?q=a+b"],
      ["/aoe-logo.png", "https://aoe.ai/aoe-logo.png"],
    ]) {
      const req = request(path, host);
      const res = await proxy(req);
      assert.equal(res.status, 301, host + path);
      assert.equal(res.headers.get("location"), expected, host + path);
    }
  }
});

test("www redirect always goes to aoe.ai", async () => {
  for (const path of ["//evil.example/a", "/\\evil.example", "/@evil.example", "https://evil.example", "/?next=https://evil.example"]) {
    const target = new URL(wwwRedirectTarget("www.aoe.ai", path, "?next=https://evil.example"));
    assert.equal(target.origin, "https://aoe.ai", path);
  }
  for (const path of ["//evil.example/a", "/@evil.example", "/https://evil.example"]) {
    const req = new NextRequest(new URL("http://localhost:3000"), { headers: { host: "www.aoe.ai", "x-aoe-origin-secret": "test-lock-secret-value", "x-forwarded-host": "evil.example" } });
    req.nextUrl.pathname = path;
    const res = await proxy(req);
    assert.equal(res.status, 301);
    assert.equal(new URL(res.headers.get("location")).origin, "https://aoe.ai");
  }
});

test("other hosts are not www redirects", () => {
  for (const host of [null, "", "aoe.ai", "aoe.name", "www.aoe.name", "play.aoe.ai", "mail.aoe.ai", "www.aoe.ai.evil.example", "wwwxaoe.ai", "evilwww.aoe.ai", "www.aoe.ai:abc"]) {
    assert.equal(wwwRedirectTarget(host, "/", ""), null, String(host));
  }
});

test("origin lock still refuses requests before the www redirect", async () => {
  const res = await proxy(request("/experience", "www.aoe.ai", false));
  assert.equal(res.status, 403);
  assert.equal(res.headers.get("location"), null);
});

test("proxy matcher includes static files for www.aoe.ai", () => {
  assert.deepEqual(config.matcher[1], { source: "/:path*", has: [{ type: "host", value: "www\\.aoe\\.ai" }] });
});
