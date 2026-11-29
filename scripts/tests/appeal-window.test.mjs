import { test } from "node:test";
import assert from "node:assert/strict";
import { monthsLater } from "../../src/lib/moderation/appeal-window.ts";

test("UTC calendar months match Postgres make_interval (month-end, leap year)", () => {
  // 31 Jan + 1 month → last day of February
  assert.equal(monthsLater("2026-01-31T00:00:00.000Z", 1), "2026-02-28T00:00:00.000Z");
  // Leap year: 31 Jan 2024 + 1 month → 29 Feb
  assert.equal(monthsLater("2024-01-31T12:00:00.000Z", 1), "2024-02-29T12:00:00.000Z");
  // 31 Aug + 6 months → 28 Feb
  assert.equal(monthsLater("2025-08-31T00:00:00.000Z", 6), "2026-02-28T00:00:00.000Z");
  // 29 Feb 2024 + 12 months → 28 Feb 2025
  assert.equal(monthsLater("2024-02-29T00:00:00.000Z", 12), "2025-02-28T00:00:00.000Z");
  // 29 Feb 2024 + 24 months → 28 Feb 2026
  assert.equal(monthsLater("2024-02-29T00:00:00.000Z", 24), "2026-02-28T00:00:00.000Z");
  // Mid-month and 31 Dec keep the same day
  assert.equal(monthsLater("2025-12-15T00:00:00.000Z", 1), "2026-01-15T00:00:00.000Z");
  assert.equal(monthsLater("2025-12-31T00:00:00.000Z", 1), "2026-01-31T00:00:00.000Z");
});

test("keeps the UTC time of day, including the Asia/Shanghai example", () => {
  // Browser in Asia/Shanghai (UTC+8) would see 2026-02-28T16:00Z as 1 Mar local.
  // The old local monthsLater() showed 1 Sep; the database (UTC) ends on 28 Aug 16:00Z.
  assert.equal(monthsLater("2026-02-28T16:00:00.000Z", 6), "2026-08-28T16:00:00.000Z");
  // America/Los_Angeles: 2026-03-01T00:00Z + 1 month stays 1 Apr 00:00 UTC
  assert.equal(monthsLater("2026-03-01T00:00:00.000Z", 1), "2026-04-01T00:00:00.000Z");
});

test("bad input is empty, not a thrown error", () => {
  assert.equal(monthsLater("not-a-date", 6), "");
  assert.equal(monthsLater("", 6), "");
});
