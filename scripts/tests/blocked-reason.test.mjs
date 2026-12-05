import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BLOCKED_REASON_MAX_AGE_MS,
  BLOCKED_REASON_STORAGE_KEY,
  clearBlockedUnknownReason,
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
    assert.match(storage.getItem(BLOCKED_REASON_STORAGE_KEY), /^unknown:\d+$/);
    assert.equal(takeBlockedUnknownReason(), true);
    assert.equal(storage.getItem(BLOCKED_REASON_STORAGE_KEY), null);
    assert.equal(takeBlockedUnknownReason(), false);
    storage.setItem(BLOCKED_REASON_STORAGE_KEY, "blocked");
    assert.equal(takeBlockedUnknownReason(), false); // only "unknown:<time>"
    assert.equal(storage.getItem(BLOCKED_REASON_STORAGE_KEY), null);
    storage.setItem(BLOCKED_REASON_STORAGE_KEY, "unknown"); // old format, no time: ignored
    assert.equal(takeBlockedUnknownReason(), false);
    assert.equal(storage.getItem(BLOCKED_REASON_STORAGE_KEY), null);
  } finally {
    delete globalThis.sessionStorage;
  }
});

test("a flag older than 60 seconds is ignored and still cleared", () => {
  const storage = fakeStorage();
  globalThis.sessionStorage = storage;
  try {
    const t0 = 1_000_000;
    storeBlockedUnknownReason(t0);
    assert.equal(takeBlockedUnknownReason(t0 + BLOCKED_REASON_MAX_AGE_MS + 1), false); // stale
    assert.equal(storage.getItem(BLOCKED_REASON_STORAGE_KEY), null); // cleared on read
    storeBlockedUnknownReason(t0);
    assert.equal(takeBlockedUnknownReason(t0 + BLOCKED_REASON_MAX_AGE_MS), true); // exactly 60 s still counts
    storeBlockedUnknownReason(t0);
    assert.equal(takeBlockedUnknownReason(t0 + 5_000), true); // fresh
    storeBlockedUnknownReason(t0 + 10_000);
    assert.equal(takeBlockedUnknownReason(t0), false); // time in the future is not trusted
    assert.equal(takeBlockedUnknownReason(t0 + 20_000), false); // already cleared
  } finally {
    delete globalThis.sessionStorage;
  }
});

test("clearBlockedUnknownReason removes the flag and never throws", () => {
  const storage = fakeStorage();
  globalThis.sessionStorage = storage;
  try {
    storeBlockedUnknownReason();
    clearBlockedUnknownReason();
    assert.equal(storage.getItem(BLOCKED_REASON_STORAGE_KEY), null);
    assert.equal(takeBlockedUnknownReason(), false);
  } finally {
    delete globalThis.sessionStorage;
  }
  clearBlockedUnknownReason(); // no storage at all: must not throw
});
