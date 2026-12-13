import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// The visitor address sent to Supabase Auth in Sb-Forwarded-For
// (src/lib/client-ip.ts). The settings are read when the module loads, so each
// case runs in its own small Node process with its own settings.

const repo = fileURLToPath(new URL("../..", import.meta.url));
const moduleUrl = new URL("../../src/lib/client-ip.ts", import.meta.url).href;

function ask(settings, headers) {
  const env = { ...process.env };
  delete env.CLIENT_IP_HEADER;
  delete env.TRUSTED_PROXY_COUNT;
  Object.assign(env, settings);
  const code = [
    "const m = await import(" + JSON.stringify(moduleUrl) + ");",
    "const h = new Headers(" + JSON.stringify(headers) + ");",
    "console.log(JSON.stringify({ ip: m.visitorIpForAuth(h), options: m.forwardedForOptions(h) }));",
  ].join("\n");
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { cwd: repo, env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim().split("\n").pop());
}

test("no proxy setting: no address is trusted, even if the visitor sends one", () => {
  const r = ask({}, { "x-forwarded-for": "203.0.113.9", "cf-connecting-ip": "203.0.113.9", "x-real-ip": "203.0.113.9" });
  assert.equal(r.ip, null);
  assert.deepEqual(r.options, {});
});

test("TRUSTED_PROXY_COUNT=1: the rightmost X-Forwarded-For entry is used, spoofed left entries ignored", () => {
  const r = ask({ TRUSTED_PROXY_COUNT: "1" }, { "x-forwarded-for": "1.2.3.4, 198.51.100.7, 203.0.113.9" });
  assert.equal(r.ip, "203.0.113.9");
  assert.deepEqual(r.options, { global: { headers: { "sb-forwarded-for": "203.0.113.9" } } });
});

test("TRUSTED_PROXY_COUNT=2: the entry two places from the right is used", () => {
  const r = ask({ TRUSTED_PROXY_COUNT: "2" }, { "x-forwarded-for": "1.2.3.4, 203.0.113.9, 10.0.0.1" });
  assert.equal(r.ip, "203.0.113.9");
});

test("TRUSTED_PROXY_COUNT: too few entries gives no address", () => {
  assert.equal(ask({ TRUSTED_PROXY_COUNT: "2" }, { "x-forwarded-for": "203.0.113.9" }).ip, null);
});

test("TRUSTED_PROXY_COUNT: a bad setting (0, 6, text) trusts nothing", () => {
  for (const bad of ["0", "6", "one"]) {
    assert.equal(ask({ TRUSTED_PROXY_COUNT: bad }, { "x-forwarded-for": "203.0.113.9" }).ip, null, bad);
  }
});

test("CLIENT_IP_HEADER: only the named header is read", () => {
  const r = ask({ CLIENT_IP_HEADER: "cf-connecting-ip" }, { "cf-connecting-ip": "203.0.113.9", "x-forwarded-for": "1.2.3.4" });
  assert.equal(r.ip, "203.0.113.9");
  assert.equal(ask({ CLIENT_IP_HEADER: "cf-connecting-ip" }, { "x-forwarded-for": "203.0.113.9" }).ip, null);
});

test("IPv6 is sent whole (not cut to its /64), and ports/brackets are removed", () => {
  assert.equal(ask({ CLIENT_IP_HEADER: "x-real-ip" }, { "x-real-ip": "2001:db8:1:2:3:4:5:6" }).ip, "2001:db8:1:2:3:4:5:6");
  assert.equal(ask({ CLIENT_IP_HEADER: "x-real-ip" }, { "x-real-ip": "[2001:db8::1]:443" }).ip, "2001:db8::1");
  assert.equal(ask({ TRUSTED_PROXY_COUNT: "1" }, { "x-forwarded-for": "203.0.113.9:51234" }).ip, "203.0.113.9");
  assert.equal(ask({ CLIENT_IP_HEADER: "x-real-ip" }, { "x-real-ip": "::ffff:203.0.113.9" }).ip, "203.0.113.9");
});

test("invalid values are dropped, so no header is sent", () => {
  for (const bad of ["", "unknown", "999.1.1.1", "203.0.113.9, evil", "<script>", "2001:db8::gg"]) {
    const r = ask({ CLIENT_IP_HEADER: "x-real-ip" }, { "x-real-ip": bad });
    assert.equal(r.ip, null, JSON.stringify(bad));
    assert.deepEqual(r.options, {}, JSON.stringify(bad));
  }
});
