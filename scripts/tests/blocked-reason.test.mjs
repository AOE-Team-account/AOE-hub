import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BLOCKED_REASON_STORAGE_KEY,
  storeBlockedUnknownReason,
  takeBlockedUnknownReason,
} from "../../src/lib/geo/blocked-reason.ts";

function fakeStorage() {
  const map = new Map();
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
    _map: map,
  };
}

test("takeBlockedUnknownReason is false when storage is missing", () => {
  const saved = globalThis.sessionStorage;
  // eslint-disable-next-line no-global-assign
  delete globalThis.sessionStorage;
  try {
    storeBlockedUnknownReason(); // must not throw
    assert.equal(takeBlockedUnknownReason(), false);
  } finally {
    if (saved === undefined) delete globalThis.sessionStorage;
    else globalThis.sessionStorage = saved;
  }
});

test("store then take reads unknown and clears it; later takes are false", () => {
  const storage = fakeStorage();
  globalThis.sessionStorage = storage;
  try {
    assert.equal(takeBlockedUnknownReason(), false); // default: country version
    storeBlockedUnknownReason();
    assert.equal(storage.getItem(BLOCKED_REASON_STORAGE_KEY), "unknown");
    assert.equal(takeBlockedUnknownReason(), true);
    assert.equal(storage.getItem(BLOCKED_REASON_STORAGE_KEY), null);
    assert.equal(takeBlockedUnknownReason(), false);
    storage.setItem(BLOCKED_REASON_STORAGE_KEY, "blocked");
    assert.equal(takeBlockedUnknownReason(), false); // only the exact value "unknown"
    assert.equal(storage.getItem(BLOCKED_REASON_STORAGE_KEY), null);
  } finally {
    delete globalThis.sessionStorage;
  }
});
