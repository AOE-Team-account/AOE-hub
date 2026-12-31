import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

test("LanguageSelect allows signed-out visitors to open and submit Add another language", () => {
  const src = read("src/components/ui/LanguageSelect.tsx");
  assert.ok(!src.includes("requireAuth"), "LanguageSelect must not call requireAuth()");
  assert.ok(!src.includes("useAuth"), "LanguageSelect should not depend on useAuth()");
});

test("/api/i18n/add drops sign-in gate, uses clientIp, keeps cross-site guard, and /api/i18n/fill stays member-only", () => {
  const addSrc = read("src/app/api/i18n/add/route.ts");
  assert.ok(!addSrc.includes("sign_in_required"), "/api/i18n/add must allow signed-out visitors");
  assert.ok(addSrc.includes("refuseCrossSite(request)"), "/api/i18n/add must keep refuseCrossSite");
  assert.ok(addSrc.includes("clientIp(request)"), "/api/i18n/add must use clientIp()");
  assert.ok(addSrc.includes("isAddLanguageRateLimited"), "/api/i18n/add must use isAddLanguageRateLimited");

  const fillSrc = read("src/app/api/i18n/fill/route.ts");
  assert.ok(fillSrc.includes("sign_in_required"), "/api/i18n/fill must remain member-only");

  const budgetSrc = read("src/lib/translate/budget.ts");
  assert.match(budgetSrc, /setting\("new_language_daily_cap",\s*3\)/);
  assert.match(budgetSrc, /setting\("max_ai_languages",\s*30\)/);
});

test("isAddLanguageRateLimited enforces per-IP, per-network, unknown-IP, member, and per-language limits", async () => {
  const { isAddLanguageRateLimited } = await import(path.join(root, "src/lib/translate/add-rate-limit.ts"));

  function makeCounter() {
    const counts = new Map();
    return async (key, limit) => {
      const n = (counts.get(key) ?? 0) + 1;
      counts.set(key, n);
      return n > limit;
    };
  }

  // Guest with IP: 3 add attempts/hour allowed, 4th blocked
  const c1 = makeCounter();
  assert.equal(await isAddLanguageRateLimited(c1, { ip: "203.0.113.10" }, { kind: "add" }), false);
  assert.equal(await isAddLanguageRateLimited(c1, { ip: "203.0.113.10" }, { kind: "add" }), false);
  assert.equal(await isAddLanguageRateLimited(c1, { ip: "203.0.113.10" }, { kind: "add" }), false);
  assert.equal(await isAddLanguageRateLimited(c1, { ip: "203.0.113.10" }, { kind: "add" }), true);

  // Rotating IPs in the same /24 network hits the /24 cap of 6
  const c2 = makeCounter();
  for (let i = 1; i <= 6; i++) {
    assert.equal(await isAddLanguageRateLimited(c2, { ip: `203.0.113.${i}` }, { kind: "add" }), false);
  }
  assert.equal(await isAddLanguageRateLimited(c2, { ip: "203.0.113.99" }, { kind: "add" }), true);

  // Guest with null IP (no proxy header): tight shared bucket of 2
  const c3 = makeCounter();
  assert.equal(await isAddLanguageRateLimited(c3, { ip: null }, { kind: "add" }), false);
  assert.equal(await isAddLanguageRateLimited(c3, { ip: null }, { kind: "add" }), false);
  assert.equal(await isAddLanguageRateLimited(c3, { ip: null }, { kind: "add" }), true);

  // Signed-in member: 5 add attempts/hour
  const c4 = makeCounter();
  for (let i = 0; i < 5; i++) {
    assert.equal(await isAddLanguageRateLimited(c4, { userId: "user-1" }, { kind: "add" }), false);
  }
  assert.equal(await isAddLanguageRateLimited(c4, { userId: "user-1" }, { kind: "add" }), true);

  // Build steps: per-language cap stops parallel hammering across different guest IPs
  const c5 = makeCounter();
  for (let i = 0; i < 60; i++) {
    assert.equal(await isAddLanguageRateLimited(c5, { ip: `198.51.100.${(i % 20) + 1}` }, { kind: "build", lang: "ja" }), false);
  }
  assert.equal(await isAddLanguageRateLimited(c5, { ip: "198.51.100.250" }, { kind: "build", lang: "ja" }), true);
});
