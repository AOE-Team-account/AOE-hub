#!/usr/bin/env node
// Measures axe color-contrast for all 16 themes x light/dark on the same pages,
// so an old look (54219e2) and the stage 1 look can be compared combination by combination.
import fs from "node:fs";
import path from "node:path";
import { chromium } from "/var/tmp/sand-playwright-runtime/3ac1efd15cdd502534dfe96f77c725f2/node_modules/playwright-core/index.mjs";

const args = process.argv.slice(2);
const getArg = (n, d) => { const i = args.indexOf(n); return i !== -1 && args[i + 1] ? args[i + 1] : d; };
const LABEL = getArg("--label", "run");
const BASE_URL = getArg("--base-url", "http://127.0.0.1:3199");
const OUT = getArg("--out", `/workspace/aoe-hub/members-redesign-audit/contrast-${LABEL}.json`);
const AXE_PATH = "/workspace/aoe-hub-next/node_modules/axe-core/axe.min.js";
const THEMES = ["default", "clay", "meadow", "plumcream", "rose", "stone", "sketch", "amber", "citrus", "bubblegum", "ocean", "violet", "brick", "harvest", "olive", "espresso"];
const PAGES = [
  { name: "experience (logged out)", url: "/experience", signIn: false },
  { name: "experience (signed in)", url: "/experience", signIn: true },
  { name: "files (logged out)", url: "/files", signIn: false },
  { name: "post detail (signed in)", url: "/experience/10000000-0000-4000-8000-000000000002", signIn: true },
];

const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true });
const out = { label: LABEL, timestamp: new Date().toISOString(), combos: {} };

async function signIn(page) {
  await page.goto(`${BASE_URL}/login`, { waitUntil: "load" });
  await page.fill('input[type="email"]', "member@example.test");
  await page.fill('input[type="password"]', "local-test-pass");
  await Promise.all([
    page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 15000 }).catch(() => null),
    page.click('button[type="submit"]'),
  ]);
  await page.waitForTimeout(800);
}

for (const pg of PAGES) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  if (pg.signIn) await signIn(page);
  await page.goto(BASE_URL + pg.url, { waitUntil: "load" });
  for (const themeKey of THEMES) {
    for (const dark of [false, true]) {
      const key = `${themeKey} ${dark ? "dark" : "light"}`;
      await page.evaluate(({ themeKey, dark }) => {
        localStorage.setItem("aoehub.theme", JSON.stringify({ themeKey, dark, textZoom: 1, fontChoice: "default" }));
      }, { themeKey, dark });
      await page.reload({ waitUntil: "load" });
      await page.waitForTimeout(1000); // let colour transitions finish
      await page.addScriptTag({ path: AXE_PATH });
      const nodes = await page.evaluate(async () => {
        const res = await window.axe.run(document, { runOnly: { type: "rule", values: ["color-contrast"] } });
        return res.violations.flatMap((v) => v.nodes.map((n) => {
          const d = (n.any || []).concat(n.all || []).map((c) => c.data).find(Boolean) || {};
          return { target: n.target.join(" "), ratio: d.contrastRatio ?? null, fg: d.fgColor ?? null, bg: d.bgColor ?? null, text: (n.html.match(/>([^<]{1,40})</) || [])[1] || "" };
        }));
      });
      out.combos[key] ??= { pages: {}, total: 0, minRatio: null };
      out.combos[key].pages[pg.name] = nodes;
    }
  }
  await ctx.close();
}
for (const key of Object.keys(out.combos)) {
  const c = out.combos[key];
  const all = Object.values(c.pages).flat();
  c.total = all.length;
  const ratios = all.map((n) => n.ratio).filter((x) => typeof x === "number");
  c.minRatio = ratios.length ? Math.min(...ratios) : null;
}
await browser.close();
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
for (const [k, c] of Object.entries(out.combos)) {
  const per = Object.entries(c.pages).map(([p, n]) => `${p}=${n.length}`).join(", ");
  console.log(`${c.total ? "FAIL" : "pass"} ${k}: ${c.total} nodes, min ratio ${c.minRatio ?? "-"} (${per})`);
}
