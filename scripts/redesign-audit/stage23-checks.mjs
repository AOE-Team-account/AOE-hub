#!/usr/bin/env node
// Extra checks for redesign stages 2-3: phone control inventory (390 px) for every
// role, sideways scroll at 320/360/390/768/1024/1440, and the header Appearance menu.
// Local app + local stand-in only.
import fs from "node:fs";
import path from "node:path";
import { chromium } from "/var/tmp/sand-playwright-runtime/3ac1efd15cdd502534dfe96f77c725f2/node_modules/playwright-core/index.mjs";

const args = process.argv.slice(2);
const getArg = (n, d) => { const i = args.indexOf(n); return i !== -1 && args[i + 1] ? args[i + 1] : d; };
const LABEL = getArg("--label", "run");
const BASE_URL = getArg("--base-url", "http://127.0.0.1:3199");
const OUT_DIR = getArg("--out", "/workspace/aoe-hub/members-redesign-audit/stage2-3");
const AXE_PATH = "/workspace/aoe-hub-next/node_modules/axe-core/axe.min.js";
fs.mkdirSync(OUT_DIR, { recursive: true });

const ROLES = [
  ["guest", null, ["/experience", "/files", "/buzzora", "/experience/10000000-0000-4000-8000-000000000001", "/files/20000000-0000-4000-8000-000000000001", "/buzzora/10000000-0000-4000-8000-000000000004", "/search?q=homeschool"]],
  ["member", "member@example.test", ["/experience", "/files", "/buzzora", "/experience/10000000-0000-4000-8000-000000000001", "/files/20000000-0000-4000-8000-000000000001", "/buzzora/10000000-0000-4000-8000-000000000004", "/experience/new", "/files/new", "/profile", "/settings", "/security", "/search?q=homeschool"]],
  ["watcher", "watcher@example.test", ["/mod"]],
  ["deacon", "deacon@example.test", ["/mod"]],
  ["creator", "creator@example.test", ["/creator"]],
];
const WIDTHS = [320, 360, 390, 768, 1024, 1440];

async function signIn(page, email) {
  await page.goto(BASE_URL + "/login", { waitUntil: "load" });
  await page.fill('input[type="email"]', email);
  await page.fill('input[type="password"]', "local-test-pass");
  await Promise.all([
    page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 15000 }).catch(() => null),
    page.click('button[type="submit"]'),
  ]);
  await page.waitForTimeout(900);
}
// Same control signature as audit.mjs.
async function collectControls(page) {
  return page.evaluate(() => {
    const sel = 'a, button, select, input:not([type="hidden"]), textarea, summary, [role="button"], [role="tab"], [role="menuitem"]';
    const out = [];
    for (const el of document.querySelectorAll(sel)) {
      const style = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      if (style.display === "none" || style.visibility === "hidden" || rect.width <= 0 || rect.height <= 0) continue;
      const tag = el.tagName.toLowerCase();
      const text = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 80);
      const ariaLabel = el.getAttribute("aria-label") || "";
      const title = el.getAttribute("title") || "";
      const placeholder = el.getAttribute("placeholder") || "";
      const href = tag === "a" ? (el.getAttribute("href") || "") : "";
      const type = el.getAttribute("type") || "";
      const role = el.getAttribute("role") || "";
      const id = el.id || "";
      const name = el.getAttribute("name") || "";
      const label = ariaLabel || text || placeholder || title || id || name || href || tag;
      out.push(tag + "|" + role + "|" + type + "|" + label.toLowerCase().slice(0, 60) + "|" + href.split("?")[0]);
    }
    return out;
  });
}

const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true });
const result = { label: LABEL, timestamp: new Date().toISOString(), phoneInventory: [], overflow: [], consoleErrors: [], appearance: [] };

for (const [role, email, pages] of ROLES) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  page.on("console", (m) => { if (m.type() === "error") result.consoleErrors.push(role + ": " + m.text().slice(0, 160)); });
  page.on("pageerror", (e) => result.consoleErrors.push(role + " pageerror: " + e.message.slice(0, 160)));
  if (email) await signIn(page, email);
  for (const p of pages) {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(BASE_URL + p, { waitUntil: "load" });
    if (p.endsWith("/new")) await page.waitForSelector(".ProseMirror", { timeout: 4000 }).catch(() => {});
    await page.waitForTimeout(400);
    const controls = await collectControls(page);
    // header menus opened on the board page, so their items count too
    const openMenus = {};
    if (p === "/experience" || p === "/mod" || p === "/creator") {
      const got = page.locator('.cookie-notice button').filter({ hasText: /got it/i }).first();
      if (await got.isVisible().catch(() => false)) { await got.click().catch(() => {}); await page.waitForTimeout(200); }
      for (const [name, sel] of [["appearance", ".appearance-btn"], ["plus", ".plus-btn"], ["bell", '.topbar button[aria-label*="otification"]'], ["account", ".avatar-btn"]]) {
        const b = page.locator(sel).first();
        if (!(await b.count()) || !(await b.isVisible())) continue;
        await b.click().catch(() => {});
        await page.waitForTimeout(250);
        openMenus[name] = await collectControls(page);
        await page.keyboard.press("Escape");
        await b.click().catch(() => {});
        await page.waitForTimeout(150);
      }
    }
    // same open states the baseline recorded: AI chat, and reviewer Browse / Creator tabs
    const openStates = {};
    if (p === "/experience") {
      const got2 = page.locator('.cookie-notice button').filter({ hasText: /got it/i }).first();
      if (await got2.isVisible().catch(() => false)) { await got2.click().catch(() => {}); await page.waitForTimeout(200); }
      const fab = page.locator("#ai-fab-btn");
      if (await fab.isVisible().catch(() => false)) {
        await fab.click().catch(() => {});
        await page.waitForTimeout(300);
        openStates["ai-assistant-open"] = await collectControls(page);
        await fab.click().catch(() => {});
        await page.keyboard.press("Escape");
        await page.waitForTimeout(200);
      }
    }
    const tabNames = p === "/mod" ? [["mod-browse-tab", /browse the hub/i]] : p === "/creator" ? [["creator-tab-browse-the-hub", /browse the hub/i], ["creator-tab-people", /^\s*people/i], ["creator-tab-accounts", /^\s*accounts/i]] : [];
    for (const [name, rx] of tabNames) {
      const t = page.locator("main button").filter({ hasText: rx }).first();
      if (await t.isVisible().catch(() => false)) {
        await t.click().catch(() => {});
        await page.waitForTimeout(400);
        openStates[name] = await collectControls(page);
      }
    }
    result.phoneInventory.push({ role, page: p, controls, openMenus, openStates });
    for (const w of WIDTHS) {
      await page.setViewportSize({ width: w, height: 844 });
      await page.waitForTimeout(200);
      const ov = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth }));
      const headerRight = await page.evaluate(() => {
        const els = [...document.querySelectorAll(".topbar button, .topbar select, .topbar a")].filter((e) => e.offsetWidth);
        return Math.max(0, ...els.map((e) => Math.round(e.getBoundingClientRect().right)));
      });
      result.overflow.push({ role, page: p, width: w, ...ov, overflow: ov.scrollWidth > ov.innerWidth + 1, headerRightEdge: headerRight, headerPastEdge: headerRight > ov.innerWidth + 1 });
    }
  }
  await ctx.close();
}

// ---------------- Appearance menu ----------------
const rec = (name, mode, ok, detail) => result.appearance.push({ name, mode, status: ok ? "PASS" : "FAIL", detail });
const stored = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("aoehub.theme") || "{}"));
async function openAppearance(page) {
  const b = page.locator(".appearance-btn");
  if (!(await b.count()) || !(await b.isVisible())) return false;
  if ((await b.getAttribute("aria-expanded")) !== "true") await b.click();
  await page.waitForTimeout(200);
  return page.locator("#appearance-panel").isVisible();
}

for (const [mode, email, width] of [["logged-out", null, 1280], ["signed-in", "member@example.test", 1280], ["signed-in, phone 390", "member@example.test", 390], ["logged-out, phone 390", null, 390]]) {
  const ctx = await browser.newContext({ viewport: { width, height: 860 } });
  const page = await ctx.newPage();
  if (email) await signIn(page, email);
  await page.goto(BASE_URL + "/experience", { waitUntil: "load" });
  await page.evaluate(() => localStorage.setItem("aoehub.theme", JSON.stringify({ themeKey: "default", dark: false, textZoom: 1, fontChoice: "default" })));
  await page.reload({ waitUntil: "load" });
  await page.waitForTimeout(700);

  const opened = await openAppearance(page);
  rec("Appearance button opens the menu", mode, opened, opened ? "panel visible" : "control missing or panel did not open");
  if (!opened) { await ctx.close(); continue; }

  // dark
  await page.locator('#appearance-panel button[aria-pressed]').filter({ hasText: /^\s*dark\s*$/i }).first().click();
  await page.waitForTimeout(300);
  let s = await stored(page);
  let isDark = await page.evaluate(() => document.documentElement.classList.contains("dark"));
  rec("Appearance: Dark changes the page and is saved", mode, s.dark === true && isDark, "saved dark=" + s.dark + ", page dark=" + isDark);
  // theme
  await page.selectOption("#appearance-theme", "clay");
  await page.waitForTimeout(300);
  s = await stored(page);
  rec("Appearance: theme changes and is saved", mode, s.themeKey === "clay", "saved themeKey=" + s.themeKey);
  // font
  await page.locator('#appearance-panel [aria-labelledby="appearance-font-label"] button').filter({ hasText: /^\s*serif\s*$/i }).first().click();
  await page.waitForTimeout(300);
  s = await stored(page);
  const fam = await page.evaluate(() => getComputedStyle(document.body).fontFamily);
  rec("Appearance: font changes and is saved", mode, s.fontChoice === "serif" && /Georgia/i.test(fam), "saved fontChoice=" + s.fontChoice + ", body font " + fam);
  // text size
  await page.locator('#appearance-panel button[aria-label$="130%"]').click();
  await page.waitForTimeout(300);
  s = await stored(page);
  const zoom = await page.evaluate(() => document.querySelector("#app-root > div")?.style.zoom || "");
  rec("Appearance: text size changes and is saved", mode, s.textZoom === 1.3 && String(zoom) === "1.3", "saved textZoom=" + s.textZoom + ", zoom " + zoom);

  // reload persistence
  await page.reload({ waitUntil: "load" });
  await page.waitForTimeout(800);
  s = await stored(page);
  const after = await page.evaluate(() => ({ dark: document.documentElement.classList.contains("dark"), font: getComputedStyle(document.body).fontFamily, zoom: document.querySelector("#app-root > div")?.style.zoom || "" }));
  const persisted = s.dark === true && s.themeKey === "clay" && s.fontChoice === "serif" && s.textZoom === 1.3 && after.dark && /Georgia/i.test(after.font) && String(after.zoom) === "1.3";
  rec("Appearance: all four survive a reload", mode, persisted, JSON.stringify({ saved: s, page: after }));

  // menu shows the saved values after reload
  await openAppearance(page);
  const shown = await page.evaluate(() => ({
    dark: [...document.querySelectorAll('#appearance-panel button')].some((b) => /^\s*dark\s*$/i.test(b.textContent) && b.getAttribute("aria-pressed") === "true"),
    theme: document.querySelector("#appearance-theme")?.value,
    serif: [...document.querySelectorAll('#appearance-panel [aria-labelledby="appearance-font-label"] button')].some((b) => /serif/i.test(b.textContent) && b.getAttribute("aria-pressed") === "true"),
    size: document.querySelector('#appearance-panel button[aria-label$="130%"]')?.getAttribute("aria-pressed"),
  }));
  rec("Appearance: menu shows the saved choices after reload", mode, shown.dark && shown.theme === "clay" && shown.serif && shown.size === "true", JSON.stringify(shown));

  // keyboard: Escape closes and focus returns
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  const closed = !(await page.locator("#appearance-panel").isVisible().catch(() => false));
  const focusBack = await page.evaluate(() => document.activeElement?.classList.contains("appearance-btn"));
  rec("Appearance: Escape closes and focus returns to the button", mode, closed && focusBack, "closed=" + closed + ", focus back=" + focusBack);
  // keyboard open with ArrowDown moves focus into the panel
  await page.locator(".appearance-btn").focus();
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(300);
  const inPanel = await page.evaluate(() => Boolean(document.activeElement?.closest("#appearance-panel")));
  rec("Appearance: ArrowDown opens and moves focus into the menu", mode, inPanel, "focus inside panel=" + inPanel);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  // keyboard open with Enter, Tab reaches controls
  await page.locator(".appearance-btn").focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);
  const enterOpen = await page.locator("#appearance-panel").isVisible().catch(() => false);
  await page.keyboard.press("Tab");
  const tabInside = await page.evaluate(() => Boolean(document.activeElement?.closest("#appearance-panel")));
  rec("Appearance: Enter opens, Tab reaches its controls", mode, enterOpen && tabInside, "opened=" + enterOpen + ", Tab inside=" + tabInside);
  await page.keyboard.press("Escape");

  // header menus keyboard: account / create / bell
  if (email) {
    for (const [name, sel, panel] of [["account", ".avatar-btn", "avatar"], ["create", ".plus-btn", "plus"], ["bell", '.topbar button[aria-label*="otification"]', "notif"]]) {
      const b = page.locator(sel).first();
      if (!(await b.isVisible().catch(() => false))) { rec("Header " + name + " menu keyboard", mode, false, "control missing"); continue; }
      await b.focus();
      await page.keyboard.press("ArrowDown");
      await page.waitForTimeout(250);
      const openedMenu = await page.locator('[data-menu-panel="' + panel + '"].open').count();
      const firstFocused = await page.evaluate((panel) => Boolean(document.activeElement?.closest('[data-menu-panel="' + panel + '"]')), panel);
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Escape");
      await page.waitForTimeout(200);
      const closedMenu = (await page.locator('[data-menu-panel="' + panel + '"].open').count()) === 0;
      const back = await page.evaluate((sel) => document.activeElement === document.querySelector(sel), sel);
      rec("Header " + name + " menu: ArrowDown opens, Escape closes, focus returns", mode, openedMenu > 0 && closedMenu && back, "opened=" + (openedMenu > 0) + ", first item focused=" + firstFocused + ", closed=" + closedMenu + ", focus back=" + back);
    }
  }

  // sync with Settings (signed in only: Settings appearance is the same page for guests too, check both)
  await page.goto(BASE_URL + "/settings", { waitUntil: "load" });
  await page.waitForTimeout(700);
  const settingsShows = await page.evaluate(() => ({
    dark: [...document.querySelectorAll(".seg button")].some((b) => /^\s*dark\s*$/i.test(b.textContent) && b.classList.contains("active")),
    clayActive: [...document.querySelectorAll("button.swatch.active")].map((b) => b.getAttribute("title")).join(","),
    serif: [...document.querySelectorAll(".seg button")].some((b) => /^\s*serif\s*$/i.test(b.textContent) && b.classList.contains("active")),
  }));
  rec("Settings shows what the Appearance menu saved", mode, settingsShows.dark && /clay/i.test(settingsShows.clayActive) && settingsShows.serif, JSON.stringify(settingsShows));
  // change in Settings -> header menu
  await page.locator(".seg button").filter({ hasText: /^\s*light\s*$/i }).first().click();
  await page.locator("button.swatch").nth(2).click();
  const rose = await page.locator("button.swatch").nth(2).getAttribute("title");
  await page.locator(".seg button").filter({ hasText: /^\s*rounded\s*$/i }).first().click();
  await page.waitForTimeout(300);
  s = await stored(page);
  await page.goto(BASE_URL + "/experience", { waitUntil: "load" });
  await page.waitForTimeout(700);
  await openAppearance(page);
  const menu = await page.evaluate(() => ({
    light: [...document.querySelectorAll('#appearance-panel button')].some((b) => /^\s*light\s*$/i.test(b.textContent) && b.getAttribute("aria-pressed") === "true"),
    theme: document.querySelector("#appearance-theme")?.value,
    rounded: [...document.querySelectorAll('#appearance-panel [aria-labelledby="appearance-font-label"] button')].some((b) => /rounded/i.test(b.textContent) && b.getAttribute("aria-pressed") === "true"),
  }));
  rec("Appearance menu shows what Settings changed", mode, menu.light && menu.theme === s.themeKey && menu.rounded && s.themeKey !== "clay", "settings set theme " + s.themeKey + " (" + rose + "); menu " + JSON.stringify(menu));
  await ctx.close();
}

await browser.close();
const baseTotal = result.phoneInventory.reduce((n, p) => n + p.controls.length, 0);
result.summary = {
  phoneControls: baseTotal,
  overflowFails: result.overflow.filter((o) => o.overflow || o.headerPastEdge).length,
  overflowChecks: result.overflow.length,
  consoleErrors: result.consoleErrors.length,
  appearancePass: result.appearance.filter((a) => a.status === "PASS").length,
  appearanceFail: result.appearance.filter((a) => a.status === "FAIL").length,
};
fs.writeFileSync(path.join(OUT_DIR, "extra-" + LABEL + ".json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result.summary));
for (const o of result.overflow.filter((o) => o.overflow || o.headerPastEdge)) console.log("OVERFLOW", JSON.stringify(o));
for (const a of result.appearance) console.log("[" + a.status + "] (" + a.mode + ") " + a.name + " — " + a.detail);
if (result.consoleErrors.length) console.log("console:", JSON.stringify(result.consoleErrors.slice(0, 8)));
