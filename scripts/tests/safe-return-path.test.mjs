import { test } from "node:test";
import assert from "node:assert/strict";
import { isSafeReturnPath, safeReturnPath, DEFAULT_RETURN_PATH, MAX_RETURN_PATH_LENGTH } from "../../src/lib/safe-return-path.ts";

test("good paths are kept", () => {
  assert.equal(safeReturnPath("/support"), "/support");
  assert.equal(isSafeReturnPath("/support"), "/support");
  assert.equal(safeReturnPath("/experience"), "/experience");
  assert.equal(safeReturnPath("/support/thank-you"), "/support/thank-you");
  assert.equal(isSafeReturnPath("/support/thank-you"), "/support/thank-you");
});

test("confirm-route return paths are kept, with confirm's default fallback", () => {
  assert.equal(safeReturnPath("/onboarding", "/"), "/onboarding");
  assert.equal(isSafeReturnPath("/onboarding"), "/onboarding");
  assert.equal(safeReturnPath("/reset-password", "/"), "/reset-password");
  assert.equal(isSafeReturnPath("/reset-password"), "/reset-password");
  assert.equal(safeReturnPath("/", "/"), "/");
  assert.equal(isSafeReturnPath("/"), "/");
  assert.equal(safeReturnPath("//evil.com", "/"), "/");
});

test("unsafe paths are rejected", () => {
  const bad = ["//evil.com", "https://evil.com", "/\\evil.com", "%2F%2Fevil.com", "javascript:", ""];
  for (const value of bad) {
    assert.equal(isSafeReturnPath(value), null, `should reject ${JSON.stringify(value)}`);
    assert.equal(safeReturnPath(value, DEFAULT_RETURN_PATH), DEFAULT_RETURN_PATH);
  }
});

test("paths of 2048 characters are kept when otherwise valid, 2049 or longer are rejected", () => {
  const prefix = "/support/";
  const allowed = prefix + "a".repeat(MAX_RETURN_PATH_LENGTH - prefix.length);
  const tooLong = allowed + "a";
  assert.equal(allowed.length, 2048);
  assert.equal(tooLong.length, 2049);
  assert.equal(isSafeReturnPath(allowed), allowed);
  assert.equal(safeReturnPath(allowed), allowed);
  assert.equal(isSafeReturnPath(tooLong), null);
  assert.equal(safeReturnPath(tooLong), DEFAULT_RETURN_PATH);
});

