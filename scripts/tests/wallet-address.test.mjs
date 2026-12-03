import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { WALLET_ADDRESS, SHOW_TRON_ROW } from "../../src/app/support/placeholders.ts";

const EXPECTED = "4BEjQhSeP8dh55DrgxopnXjbsHai7G21BXnbiERsp2rn";
const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

test("displayed wallet address is the exact Solana address, 44 characters", () => {
  assert.equal(WALLET_ADDRESS, EXPECTED);
  assert.equal(WALLET_ADDRESS.length, 44);
});

test("support page shows that address for both USDC and USDT, and hides Tron", () => {
  assert.equal(SHOW_TRON_ROW, false);
  const src = readFileSync(join(root, "src/app/support/SupportPageClient.tsx"), "utf8");
  const usdc = src.match(/key: "usdc-sol",[\s\S]*?address: ([^,]+),/);
  const usdt = src.match(/key: "usdt-sol",[\s\S]*?address: ([^,]+),/);
  assert.equal(usdc?.[1].trim(), "WALLET_ADDRESS");
  assert.equal(usdt?.[1].trim(), "WALLET_ADDRESS");
  assert.equal(src.includes('address: t("support.rows.1.address")'), false);
  assert.equal(src.includes('address: t("support.rows.2.address")'), false);
});
