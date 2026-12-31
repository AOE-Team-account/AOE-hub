import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const root = fileURLToPath(new URL("../../", import.meta.url));
const endpoint = "https://s3.us-west-004.backblazeb2.com";
const bucketOrigin = "https://test-bucket.s3.us-west-004.backblazeb2.com";

function setup(overrides = {}) {
  const env = {
    NODE_ENV: "production",
    R2_ACCOUNT_ID: "1234567890abcdef",
    B2_FILES_ENDPOINT: endpoint + "/prefix/",
    B2_FILES_BUCKET_NAME: "test-bucket",
    B2_FILES_KEY_ID: "dummy",
    B2_FILES_APPLICATION_KEY: "dummy",
    B2_FILES_REGION: "us-west-004",
    ...overrides,
  };
  for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k];
  const cache = new Map();
  function load(file) {
    const resolved = file.endsWith(".ts") ? file : file + ".ts";
    if (cache.has(resolved)) return cache.get(resolved);
    const exports = {};
    cache.set(resolved, exports);
    const js = ts.transpileModule(fs.readFileSync(resolved, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2017 },
    }).outputText;
    const req = (name) => {
      if (name === "server-only") return {};
      if (name.startsWith("@/")) return load(path.join(root, "src", name.slice(2)));
      if (name.startsWith(".")) return load(path.resolve(path.dirname(resolved), name));
      return require(name);
    };
    new Function("require", "exports", "module", "process", js)(req, exports, { exports }, { env });
    return exports;
  }
  const headers = load(path.join(root, "src/lib/security-headers.ts"));
  const csp = headers.buildCsp("testnonce", "aoe.ai", "https");
  const directives = Object.fromEntries(csp.split("; ").map((d) => [d.split(" ")[0], d]));
  return { csp, directives, headers, load };
}

test("media-src allows the exact B2 host that video playback redirects to", async () => {
  const cases = [
    [{}, bucketOrigin],
    [{ B2_FILES_ENDPOINT: "s3.us-west-004.backblazeb2.com" }, bucketOrigin],
    [{ B2_FILES_ENDPOINT: endpoint + ":9443" }, bucketOrigin + ":9443"],
    [{ B2_FILES_ENDPOINT: endpoint, B2_FILES_BUCKET_NAME: "TestBucket" }, endpoint],
    [{ B2_FILES_ENDPOINT: "https://127.0.0.1:9000" }, "https://127.0.0.1:9000"],
  ];
  for (const [overrides, expected] of cases) {
    const s = setup(overrides);
    const { getB2PlaybackUrl } = s.load(path.join(root, "src/lib/storage/b2.ts"));
    const redirect = new URL(await getB2PlaybackUrl("folder/video.mp4", "video/mp4"));
    assert.equal(redirect.origin, expected);
    assert.equal(
      s.directives["media-src"],
      "media-src 'self' blob: https://1234567890abcdef.r2.cloudflarestorage.com https://*.1234567890abcdef.r2.cloudflarestorage.com " + redirect.origin,
    );
  }
});

test("B2 adds no wildcard or broader Backblaze source", () => {
  const s = setup();
  const before = setup({ B2_FILES_ENDPOINT: undefined });
  const oldTokens = before.directives["media-src"].split(" ");
  const added = s.directives["media-src"].split(" ").slice(oldTokens.length);
  assert.deepEqual(added, [bucketOrigin]);
  assert.doesNotMatch(added.join(" "), /\*/);
  assert.equal(new URL(added[0]).origin, added[0]);
  const backblaze = s.csp.split(/[ ;]+/).filter((token) => token.includes("backblazeb2"));
  assert.deepEqual(backblaze, [bucketOrigin]);
});

test("B2 leaves every other CSP directive unchanged", () => {
  const s = setup();
  const before = setup({ B2_FILES_ENDPOINT: undefined });
  assert.deepEqual(Object.keys(s.directives), Object.keys(before.directives));
  for (const name of Object.keys(before.directives)) {
    if (name !== "media-src") assert.equal(s.directives[name], before.directives[name], name);
  }
  assert.equal(s.headers.GARDEN_CSP, before.headers.GARDEN_CSP);
  assert.doesNotMatch(s.headers.GARDEN_CSP, /backblazeb2/);
});

test("a missing or invalid B2 endpoint adds nothing and does not throw", () => {
  const expected = setup({ B2_FILES_ENDPOINT: undefined }).csp;
  for (const B2_FILES_ENDPOINT of [
    undefined, "", "   ", "///", "not a url", "https://", "ftp://s3.us-west-004.backblazeb2.com",
    "https://*.backblazeb2.com", "*", "https://user:pass@s3.us-west-004.backblazeb2.com",
    "https://s3.us-west-004.backblazeb2.com:99999", "https://example.com;connect-src",
    "https://example.com; connect-src *",
  ]) {
    let s;
    assert.doesNotThrow(() => { s = setup({ B2_FILES_ENDPOINT }); }, String(B2_FILES_ENDPOINT));
    assert.equal(s.csp, expected, String(B2_FILES_ENDPOINT));
  }
  assert.equal(setup({ B2_FILES_BUCKET_NAME: undefined }).csp, expected);
  assert.doesNotMatch(expected, /backblazeb2/);
});
