import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// The Cloudflare origin lock (src/lib/origin-lock.ts): off while
// ORIGIN_LOCK_SECRET is unset or empty; otherwise only requests carrying the
// exact "x-aoe-origin-secret" header may pass.

const repo = fileURLToPath(new URL("../..", import.meta.url));
const moduleUrl = new URL("../../src/lib/origin-lock.ts", import.meta.url).href;
const SECRET = "test-lock-secret-value";

// ask(settings, headers, explicit): calls isOriginLockAllowed. Without
// "explicit", the default (read from ORIGIN_LOCK_SECRET) is used.
function ask(settings, headers, explicit) {
  const env = { ...process.env };
  delete env.ORIGIN_LOCK_SECRET;
  Object.assign(env, settings);
  const args = explicit === undefined ? "" : ", " + JSON.stringify(explicit);
  const code = [
    "const m = await import(" + JSON.stringify(moduleUrl) + ");",
    "const h = new Headers(" + JSON.stringify(headers) + ");",
    "console.log(JSON.stringify({ allowed: m.isOriginLockAllowed(h" + args + "), header: m.ORIGIN_LOCK_HEADER }));",
  ].join("\n");
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { cwd: repo, env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim().split("\n").pop());
}

test("the header name is x-aoe-origin-secret", () => {
  assert.equal(ask({}, {}).header, "x-aoe-origin-secret");
});

test("unset secret: lock is off, requests pass with or without a header", () => {
  assert.equal(ask({}, {}).allowed, true);
  assert.equal(ask({}, { "x-aoe-origin-secret": "anything" }).allowed, true);
});

test("empty or blank secret: lock is off", () => {
  assert.equal(ask({ ORIGIN_LOCK_SECRET: "" }, {}).allowed, true);
  assert.equal(ask({ ORIGIN_LOCK_SECRET: "   " }, {}).allowed, true);
  assert.equal(ask({}, {}, "").allowed, true);
});

test("set secret: missing header is refused", () => {
  assert.equal(ask({ ORIGIN_LOCK_SECRET: SECRET }, {}).allowed, false);
});

test("set secret: wrong header is refused", () => {
  assert.equal(ask({ ORIGIN_LOCK_SECRET: SECRET }, { "x-aoe-origin-secret": "test-lock-secret-valuf" }).allowed, false);
  assert.equal(ask({ ORIGIN_LOCK_SECRET: SECRET }, { "x-aoe-origin-secret": "" }).allowed, false);
});

test("set secret: different-length header is refused without throwing", () => {
  assert.equal(ask({ ORIGIN_LOCK_SECRET: SECRET }, { "x-aoe-origin-secret": "short" }).allowed, false);
  assert.equal(ask({ ORIGIN_LOCK_SECRET: SECRET }, { "x-aoe-origin-secret": SECRET + "-and-much-longer" }).allowed, false);
});

test("set secret: exact matching header is allowed", () => {
  assert.equal(ask({ ORIGIN_LOCK_SECRET: SECRET }, { "x-aoe-origin-secret": SECRET }).allowed, true);
  // Spaces around the configured secret are ignored, as settings often carry them.
  assert.equal(ask({ ORIGIN_LOCK_SECRET: "  " + SECRET + "  " }, { "x-aoe-origin-secret": SECRET }).allowed, true);
});

test("an explicit expected secret overrides the environment", () => {
  assert.equal(ask({ ORIGIN_LOCK_SECRET: "other" }, { "x-aoe-origin-secret": SECRET }, SECRET).allowed, true);
  assert.equal(ask({ ORIGIN_LOCK_SECRET: SECRET }, { "x-aoe-origin-secret": SECRET }, "").allowed, true);
});
