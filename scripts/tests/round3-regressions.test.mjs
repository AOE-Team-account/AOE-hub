import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { register } from "node:module";

register(new URL("./ts-alias-loader.mjs", import.meta.url));
const root = new URL("../../", import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), "utf8");
const { checkOnboardingAfterSignIn, isOnboardingWaitPath } = await import("../../src/lib/auth/onboarding-after-sign-in.ts");

// ---- Fix 1: upload data safety in /api/upload/complete ----

test("a failed sealed-copy write fails the file (refund included) instead of reporting pending", () => {
  const src = read("src/app/api/upload/complete/route.ts");
  const start = src.indexOf("sha256, scan_status: \"pending\"");
  assert.ok(start > 0, "combined write exists");
  const block = src.slice(start, src.indexOf("results.push({ assetId, status: \"pending\" })", start));
  assert.match(block, /if \(hashError\) \{[\s\S]*await fail\("failed", "Could not finish the upload\."\);\s*continue;/);
  // Not added to the scan list, and the original is not queued for clean-up, when the write failed.
  const failPart = block.slice(block.indexOf("if (hashError)"), block.indexOf("sealedOriginals.push"));
  assert.doesNotMatch(failPart, /toScan\.push/);
  assert.doesNotMatch(failPart, /sealedOriginals\.push/);
  // The unused sealed copy is removed best effort, without throwing.
  assert.match(failPart, /try \{\s*await deleteStaged\(sealed\.key\);\s*\} catch/);
});

test("the original staging copy is only queued for clean-up after the sealed copy is recorded", () => {
  const src = read("src/app/api/upload/complete/route.ts");
  const pushes = [...src.matchAll(/sealedOriginals\.push\(/g)];
  assert.equal(pushes.length, 1);
  const write = src.indexOf("sha256, scan_status: \"pending\"");
  const failCheck = src.indexOf("if (hashError)", write);
  assert.ok(pushes[0].index > failCheck, "push comes after the write and its error check");
  // fail() still refunds the upload allowance, as before.
  assert.match(src, /refund_upload_allowance/);
});

// ---- Fix 2: first-time questions after sign-in ----

const base = { marker: "/experience", profileId: "u1", userId: "u1", onboardedAt: null };

test("no sign-in note: nothing happens", () => {
  assert.deepEqual(checkOnboardingAfterSignIn({ ...base, marker: null, pathname: "/files" }), { action: "none" });
});

test("profile not loaded yet, or another member's profile: keep the note", () => {
  assert.deepEqual(checkOnboardingAfterSignIn({ ...base, profileId: null, pathname: "/files" }), { action: "keep" });
  assert.deepEqual(checkOnboardingAfterSignIn({ ...base, profileId: "u2", pathname: "/files" }), { action: "keep" });
});

test("still on /login (profile loaded before the next page opened): keep the note", () => {
  assert.deepEqual(checkOnboardingAfterSignIn({ ...base, pathname: "/login" }), { action: "keep" });
});

test("a new member is sent to onboarding from whatever page they landed on, with that page as next", () => {
  assert.deepEqual(checkOnboardingAfterSignIn({ ...base, pathname: "/experience" }), { action: "redirect", to: "/onboarding?next=%2Fexperience" });
  // Target redirected (/ goes on to /experience) or the member clicked Profile during sign-in.
  assert.deepEqual(checkOnboardingAfterSignIn({ ...base, marker: "/", pathname: "/profile" }), { action: "redirect", to: "/onboarding?next=%2Fprofile" });
  assert.deepEqual(checkOnboardingAfterSignIn({ ...base, pathname: "/files/abc" }), { action: "redirect", to: "/onboarding?next=%2Ffiles%2Fabc" });
});

test("next goes through the safe return path rules", () => {
  // "/" is a safe path and is kept; pages not on the allowed list fall back to the default page.
  assert.deepEqual(checkOnboardingAfterSignIn({ ...base, pathname: "/" }), { action: "redirect", to: "/onboarding?next=%2F" });
  assert.deepEqual(checkOnboardingAfterSignIn({ ...base, pathname: "/play/x" }), { action: "redirect", to: "/onboarding?next=%2Fexperience" });
});

test("a member who already did the questions is not sent, and the note is cleared", () => {
  assert.deepEqual(checkOnboardingAfterSignIn({ ...base, onboardedAt: "2026-12-01T00:00:00Z", pathname: "/files" }), { action: "clear" });
});

test("onboarding, login, sign-up, policy and auth pages wait and keep the note", () => {
  for (const p of ["/onboarding", "/login", "/signup", "/policy/terms", "/policy", "/policies-update", "/auth/confirm", "/reset-password", "/forgot-password"]) {
    assert.equal(isOnboardingWaitPath(p), true, p);
    assert.deepEqual(checkOnboardingAfterSignIn({ ...base, pathname: p }), { action: "keep" }, p);
  }
  for (const p of ["/experience", "/files", "/profile", "/loginhelp", "/policyx"]) assert.equal(isOnboardingWaitPath(p), false, p);
});

test("the note is removed only after the check decided, and the check reruns on page changes", () => {
  const ctx = read("src/contexts/AuthContext.tsx");
  const fn = ctx.slice(ctx.indexOf("function sendToOnboardingIfNew()"), ctx.indexOf("async function loadProfile"));
  const remove = fn.indexOf("removeItem(AFTER_SIGN_IN_KEY)");
  assert.ok(remove > fn.indexOf("checkOnboardingAfterSignIn("), "note removed after the decision");
  assert.match(fn, /decision\.action === "none" \|\| decision\.action === "keep"\) return;/);
  assert.match(ctx, /useEffect\(\(\) => \{\s*sendToOnboardingIfNew\(\);[\s\S]*?\}, \[pathname\]\);/);
});

test("the login form leaves the note even when the member opened another page, and does not wait for the profile", () => {
  const login = read("src/app/login/page.tsx");
  const set = login.indexOf("sessionStorage.setItem(AFTER_SIGN_IN_KEY, target)");
  const left = login.indexOf("if (leftByLink.current || window.location.pathname !== \"/login\")");
  assert.ok(set > 0 && set < left, "note is left before the early return");
  assert.doesNotMatch(login, /await .*onboard/i);
  assert.match(login, /window\.location\.assign\(target\)/);
});
