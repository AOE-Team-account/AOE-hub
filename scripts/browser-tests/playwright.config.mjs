import { fileURLToPath } from "node:url";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const { defineConfig } = require(path.resolve(process.env.PLAYWRIGHT_MODULE || fileURLToPath(new URL("../../node_modules/playwright", import.meta.url))) + "/test");
const baseURL = process.env.AOE_TEST_BASE_URL || "http://127.0.0.1:3298";
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ||
  (fs.existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined);

export default defineConfig({
  testDir: ".",
  testMatch: "**/*.spec.mjs",
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 30000,
  reporter: "list",
  outputDir: "../test-results/browser",
  use: {
    baseURL,
    viewport: { width: 1440, height: 900 },
    locale: "en-US",
    reducedMotion: "reduce",
    browserName: "chromium",
    launchOptions: { executablePath, args: ["--no-sandbox"] },
    trace: "retain-on-failure",
  },
});
