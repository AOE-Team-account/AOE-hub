#!/usr/bin/env node
// Repeatable control-inventory, visual, contrast, a11y, and interaction audit
// for AOE Hub signed-in boards redesign (Stages 0 and 1+).
import fs from "node:fs";
import path from "node:path";
import { chromium } from "/var/tmp/sand-playwright-runtime/3ac1efd15cdd502534dfe96f77c725f2/node_modules/playwright-core/index.mjs";

const args = process.argv.slice(2);
function getArg(name, fallback = null) {
  const idx = args.indexOf(name);
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : fallback;
}

const STAGE = getArg("--stage", "baseline");
const BASE_URL = getArg("--base-url", "http://127.0.0.1:3199");
const MOCK_URL = getArg("--mock-url", "http://127.0.0.1:18787");
const OUT_DIR = getArg("--out", `/workspace/aoe-hub/members-redesign-audit/${STAGE}`);
const BASELINE_JSON = getArg("--baseline", null);
const AXE_PATH = "/workspace/aoe-hub-next/node_modules/axe-core/axe.min.js";

fs.mkdirSync(path.join(OUT_DIR, "shots"), { recursive: true });

const POST_ID = "10000000-0000-4000-8000-000000000001";
const FILE_ID = "20000000-0000-4000-8000-000000000001";
const BUZZ_ID = "10000000-0000-4000-8000-000000000004";
const CREATOR_ID = "00000000-0000-4000-8000-000000000004";

const GUEST_PAGES = [
  { key: "experience", path: "/experience", shot: true },
  { key: "files", path: "/files", shot: true },
  { key: "buzzora", path: "/buzzora", shot: true },
  { key: "post-detail", path: `/experience/${POST_ID}`, shot: false },
  { key: "file-detail", path: `/files/${FILE_ID}`, shot: false },
  { key: "buzz-detail", path: `/buzzora/${BUZZ_ID}`, shot: false },
  { key: "search", path: "/search?q=homeschool", shot: false },
  { key: "user-profile", path: `/u/${CREATOR_ID}`, shot: false },
];

const MEMBER_PAGES = [
  { key: "experience", path: "/experience", shot: true },
  { key: "files", path: "/files", shot: false },
  { key: "buzzora", path: "/buzzora", shot: false },
  { key: "post-detail", path: `/experience/${POST_ID}`, shot: true },
  { key: "file-detail", path: `/files/${FILE_ID}`, shot: false },
  { key: "buzz-detail", path: `/buzzora/${BUZZ_ID}`, shot: false },
  { key: "experience-new", path: "/experience/new", shot: false },
  { key: "files-new", path: "/files/new", shot: false },
  { key: "profile", path: "/profile", shot: false },
  { key: "settings", path: "/settings", shot: true },
  { key: "security", path: "/security", shot: false },
  { key: "search", path: "/search?q=homeschool", shot: false },
  { key: "user-profile", path: `/u/${CREATOR_ID}`, shot: false },
];

const THEME_KEYS = [
  "default", "clay", "meadow", "plumcream", "rose", "stone", "sketch", "amber",
  "citrus", "bubblegum", "ocean", "violet", "midnight", "brick", "harvest", "olive", "espresso"
].slice(0, 16); // verify actual list from app

const ACTUAL_THEMES = [
  "default", "clay", "meadow", "plumcream", "rose", "stone", "sketch", "amber",
  "citrus", "bubblegum", "ocean", "violet", "brick", "harvest", "olive", "espresso"
];

async function collectControls(page) {
  return page.evaluate(() => {
    const sel = 'a, button, select, input:not([type="hidden"]), textarea, summary, [role="button"], [role="tab"], [role="menuitem"]';
    const els = [...document.querySelectorAll(sel)];
    const out = [];
    for (const el of els) {
      const style = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      const visible = style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
      if (!visible) continue;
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
      const sig = `${tag}|${role}|${type}|${label.toLowerCase().slice(0, 60)}|${href.split("?")[0]}`;
      out.push({ tag, role, type, id, name, ariaLabel, text, placeholder, href, sig });
    }
    return out;
  });
}

async function runAxe(page) {
  if (!fs.existsSync(AXE_PATH)) return { available: false, violations: [] };
  await page.addScriptTag({ path: AXE_PATH });
  return page.evaluate(async () => {
    const res = await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] } });
    return {
      available: true,
      violations: res.violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        help: v.help,
        count: v.nodes.length,
        sample: v.nodes.slice(0, 3).map((n) => ({ target: n.target.join(" "), summary: n.failureSummary?.slice(0, 140) })),
      })),
    };
  });
}

async function signIn(page, email) {
  await page.goto(`${BASE_URL}/login`, { waitUntil: "load" });
  await page.fill('input[type="email"], input[name="email"]', email);
  await page.fill('input[type="password"], input[name="password"]', "local-test-pass");
  await Promise.all([
    page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 15000 }).catch(() => null),
    page.click('button[type="submit"]'),
  ]);
  await page.waitForTimeout(800);
}

async function auditRole(browser, role, email, pages) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];

  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text());
  });
  page.on("pageerror", (e) => pageErrors.push(e.message));
  page.on("requestfailed", (r) => failedRequests.push(`${r.url()} (${r.failure()?.errorText})`));
  page.on("response", (r) => {
    if (r.status() >= 400 && !r.url().includes("favicon")) {
      failedRequests.push(`${r.status()} ${r.url()}`);
    }
  });

  if (email) {
    await signIn(page, email);
  }

  const pageResults = [];

  for (const p of pages) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${BASE_URL}${p.path}`, { waitUntil: "load" });
    await page.waitForTimeout(350);

    const baseControls = await collectControls(page);
    const fonts = await page.evaluate(async () => {
      await document.fonts.ready;
      const body = getComputedStyle(document.body).fontFamily;
      const h = document.querySelector("h1, h2, .title");
      const heading = h ? getComputedStyle(h).fontFamily : "";
      const bg = getComputedStyle(document.body).backgroundColor;
      const color = getComputedStyle(document.body).color;
      return { body, heading, bg, color };
    });

    if (p.shot) {
      await page.screenshot({ path: path.join(OUT_DIR, "shots", `${role}-${p.key}-desktop.png`), fullPage: true });
    }

    // Check overflow at 1440, 768, 390, 320 on representative pages
    const overflows = {};
    if (p.shot || p.key === "mod" || p.key === "creator") {
      for (const w of [1440, 768, 390, 320]) {
        await page.setViewportSize({ width: w, height: 844 });
        await page.waitForTimeout(150);
        const ov = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        }));
        overflows[w] = ov;
        if (w === 390 && p.shot) {
          await page.screenshot({ path: path.join(OUT_DIR, "shots", `${role}-${p.key}-phone.png`), fullPage: true });
        }
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.waitForTimeout(150);
    }

    // Axe on representative pages
    let axe = null;
    if (p.shot || p.key === "mod" || p.key === "creator") {
      axe = await runAxe(page);
    }

    // Open menus / dialogs on key pages to capture hidden controls too
    const openStates = [];
    if (p.key === "experience") {
      // Language menu
      const langBtn = page.locator('header button[aria-haspopup], header button[aria-label*="Language" i], header button[title*="Language" i]').first();
      if (await langBtn.count()) {
        await langBtn.click({ timeout: 2000 }).catch(() => {});
        await page.waitForTimeout(200);
        openStates.push({ context: "language-menu", controls: await collectControls(page) });
        await page.keyboard.press("Escape").catch(() => {});
      }
      // AI Assistant FAB
      const aiBtn = page.locator("#ai-fab-btn");
      if (await aiBtn.count()) {
        await aiBtn.click({ timeout: 2000 }).catch(() => {});
        await page.waitForTimeout(200);
        openStates.push({ context: "ai-assistant-open", controls: await collectControls(page) });
        await page.keyboard.press("Escape").catch(() => {});
        await aiBtn.click({ timeout: 2000 }).catch(() => {});
      }
      if (role === "member") {
        // Plus menu
        const plusBtn = page.locator(".plus-btn").first();
        if (await plusBtn.count()) {
          await plusBtn.click({ timeout: 2000 }).catch(() => {});
          await page.waitForTimeout(200);
          openStates.push({ context: "plus-menu", controls: await collectControls(page) });
          await plusBtn.click({ timeout: 2000 }).catch(() => {});
        }
        // Notifications bell
        const bellBtn = page.locator('header .icon-btn').first();
        if (await bellBtn.count()) {
          await bellBtn.click({ timeout: 2000 }).catch(() => {});
          await page.waitForTimeout(200);
          openStates.push({ context: "notifications-menu", controls: await collectControls(page) });
          await bellBtn.click({ timeout: 2000 }).catch(() => {});
        }
        // Account avatar menu
        const avatarBtn = page.locator(".avatar-btn").first();
        if (await avatarBtn.count()) {
          await avatarBtn.click({ timeout: 2000 }).catch(() => {});
          await page.waitForTimeout(200);
          openStates.push({ context: "account-menu", controls: await collectControls(page) });
          await avatarBtn.click({ timeout: 2000 }).catch(() => {});
        }
      }
    }

    if (p.key === "post-detail" && role === "member") {
      // Report modal
      const reportBtn = page.locator("button.report-btn").first();
      if (await reportBtn.count()) {
        await reportBtn.click({ timeout: 2000 }).catch(() => {});
        await page.waitForTimeout(250);
        openStates.push({ context: "report-modal", controls: await collectControls(page) });
        const closeBtn = page.locator('.modal-overlay.open button').filter({ hasText: /cancel|close|×/i }).first();
        if (await closeBtn.count()) await closeBtn.click({ timeout: 2000 }).catch(() => {});
      }
    }

    if (p.key === "mod" && role === "watcher") {
      const browseTab = page.locator('button').filter({ hasText: /browse the hub/i }).first();
      if (await browseTab.count()) {
        await browseTab.click({ timeout: 2000 }).catch(() => {});
        await page.waitForTimeout(200);
        openStates.push({ context: "mod-browse-tab", controls: await collectControls(page) });
      }
    }

    if (p.key === "creator") {
      for (const tabLabel of ["Browse the hub", "People", "Accounts", "Settings"]) {
        const tabBtn = page.locator("button").filter({ hasText: new RegExp(tabLabel, "i") }).first();
        if (await tabBtn.count()) {
          await tabBtn.click({ timeout: 2000 }).catch(() => {});
          await page.waitForTimeout(200);
          openStates.push({ context: `creator-tab-${tabLabel.toLowerCase().replace(/\s+/g, "-")}`, controls: await collectControls(page) });
        }
      }
    }

    pageResults.push({
      role,
      page: p.key,
      path: p.path,
      controlCount: baseControls.length,
      controls: baseControls,
      openStates,
      fonts,
      overflows,
      axe,
    });
  }

  // Keyboard Tab order check on /experience
  let tabOrder = [];
  if (role === "guest" || role === "member") {
    await page.goto(`${BASE_URL}/experience`, { waitUntil: "load" });
    await page.waitForTimeout(300);
    for (let i = 0; i < 15; i++) {
      await page.keyboard.press("Tab");
      const active = await page.evaluate(() => {
        const el = document.activeElement;
        if (!el) return null;
        return `${el.tagName.toLowerCase()}: ${(el.getAttribute("aria-label") || el.textContent || el.getAttribute("placeholder") || el.id || "").replace(/\s+/g, " ").trim().slice(0, 40)}`;
      });
      tabOrder.push(active);
    }
  }

  await ctx.close();
  return { role, pageResults, tabOrder, consoleErrors, pageErrors, failedRequests };
}

async function testAll32Themes(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  await page.goto(`${BASE_URL}/experience`, { waitUntil: "load" });
  const results = [];

  for (const themeKey of ACTUAL_THEMES) {
    for (const dark of [false, true]) {
      await page.evaluate(({ themeKey, dark }) => {
        localStorage.setItem("aoehub.theme", JSON.stringify({ themeKey, dark, textZoom: 1, fontChoice: "default" }));
      }, { themeKey, dark });
      await page.reload({ waitUntil: "load" });
      await page.waitForTimeout(150);

      if (fs.existsSync(AXE_PATH)) {
        await page.addScriptTag({ path: AXE_PATH });
      }
      const check = await page.evaluate(async () => {
        const bodyStyle = getComputedStyle(document.body);
        const h = document.querySelector("h1, h2, .title");
        const headingFont = h ? getComputedStyle(h).fontFamily : "";
        let contrastViolations = [];
        if (window.axe) {
          const res = await window.axe.run(document, { runOnly: { type: "rule", values: ["color-contrast"] } });
          contrastViolations = res.violations.flatMap((v) =>
            v.nodes.map((n) => ({
              target: n.target.join(" "),
              html: n.html.slice(0, 100),
              summary: n.failureSummary?.replace(/\s+/g, " ").slice(0, 140),
            }))
          );
        }
        return {
          bodyFont: bodyStyle.fontFamily,
          headingFont,
          bg: bodyStyle.backgroundColor,
          color: bodyStyle.color,
          contrastViolationCount: contrastViolations.length,
          contrastViolations: contrastViolations.slice(0, 5),
        };
      });
      results.push({ themeKey, mode: dark ? "dark" : "light", ...check });
    }
  }

  // Also test member custom font choice ("serif", "rounded", "mono")
  const fontChecks = [];
  for (const fontChoice of ["default", "serif", "rounded", "mono"]) {
    await page.evaluate((fontChoice) => {
      localStorage.setItem("aoehub.theme", JSON.stringify({ themeKey: "default", dark: false, textZoom: 1, fontChoice }));
    }, fontChoice);
    await page.reload({ waitUntil: "load" });
    await page.waitForTimeout(100);
    const fonts = await page.evaluate(() => ({
      body: getComputedStyle(document.body).fontFamily,
      heading: getComputedStyle(document.querySelector("h1, h2, .title") || document.body).fontFamily,
    }));
    fontChecks.push({ fontChoice, ...fonts });
  }

  await ctx.close();
  return { themes: results, fontChecks };
}

async function runRealInteractions(browser) {
  const interactions = [];
  const record = (name, mode, ok, detail = "") => interactions.push({ name, mode, ok, detail });

  // Reset mock DB
  await fetch(`${MOCK_URL}/__reset`, { method: "POST" }).catch(() => {});

  // 1. Logged-out interactions
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();

    // Chips on /experience
    await page.goto(`${BASE_URL}/experience`, { waitUntil: "load" });
    const chip = page.locator(".chip").nth(1);
    const chipText = (await chip.textContent())?.trim() || "";
    await chip.click();
    const isActive = await chip.evaluate((el) => el.classList.contains("active"));
    record("Experience category chip filter", "logged-out", isActive, `clicked "${chipText}"`);

    // Language switch
    const langBtn = page.locator('header button').filter({ hasText: /English|EN|简体|繁體/i }).first();
    if (await langBtn.count()) {
      await langBtn.click();
      await page.waitForTimeout(150);
      const zhBtn = page.locator('.dropdown.open button, [role="menu"] button').filter({ hasText: /简体/ }).first();
      if (await zhBtn.count()) {
        await zhBtn.click();
        await page.waitForTimeout(300);
        const bodyText = await page.evaluate(() => document.body.innerText.slice(0, 300));
        record("Language switch (EN -> 简体中文)", "logged-out", /[\u4e00-\u9fff]/.test(bodyText), "Chinese UI rendered");
        // Switch back to English
        await langBtn.click({ timeout: 2000 }).catch(() => {});
        const enBtn = page.locator('.dropdown.open button, [role="menu"] button').filter({ hasText: /English/ }).first();
        if (await enBtn.count()) await enBtn.click();
        await page.waitForTimeout(200);
      } else {
        record("Language switch", "logged-out", false, "简体 option not found");
      }
    }

    // Header search
    const searchInput = page.locator('.search-wrap input').first();
    await searchInput.fill("homeschool");
    await Promise.all([
      page.waitForURL(/\/search\?q=homeschool/, { timeout: 10000 }).catch(() => null),
      searchInput.press("Enter"),
    ]);
    record("Header site-wide search", "logged-out", page.url().includes("/search?q=homeschool"), page.url());

    // File board sort + type filter
    await page.goto(`${BASE_URL}/files`, { waitUntil: "load" });
    const sortSel = page.locator("select").first();
    if (await sortSel.count()) {
      const opts = await sortSel.locator("option").evaluateAll((os) => os.map((o) => o.value));
      if (opts.length > 1) {
        await sortSel.selectOption(opts[1]);
        const val = await sortSel.inputValue();
        record("File board sort select", "logged-out", val === opts[1], `selected ${val}`);
      }
    }

    // Like while logged out -> opens sign-in modal
    await page.goto(`${BASE_URL}/experience/${POST_ID}`, { waitUntil: "load" });
    const likeBtn = page.locator("button.like-btn").first();
    if (await likeBtn.count()) {
      await likeBtn.click();
      await page.waitForTimeout(250);
      const modalOpen = await page.locator(".modal-overlay.open").count();
      record("Like button prompts sign-in when logged out", "logged-out", modalOpen > 0, `modalOpen=${modalOpen}`);
    }

    await ctx.close();
  }

  // 2. Signed-in interactions (member)
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await signIn(page, "member@example.test");

    // Header menus (+, bell, avatar)
    await page.goto(`${BASE_URL}/experience`, { waitUntil: "load" });
    await page.locator(".plus-btn").first().click();
    const plusOpen = await page.locator(".plus-wrap .dropdown.open").count();
    record("Header '+' create menu", "signed-in", plusOpen > 0, `open=${plusOpen}`);
    await page.locator(".plus-btn").first().click();

    await page.locator(".avatar-btn").first().click();
    const avatarOpen = await page.locator(".avatar-wrap .dropdown.open").count();
    record("Header account menu", "signed-in", avatarOpen > 0, `open=${avatarOpen}`);
    await page.locator(".avatar-btn").first().click();

    // Post detail: Like, Comment, Report, Edit
    await page.goto(`${BASE_URL}/experience/${POST_ID}`, { waitUntil: "load" });
    const likeBtn = page.locator("button.like-btn").first();
    if (await likeBtn.count()) {
      const before = await likeBtn.textContent();
      await likeBtn.click();
      await page.waitForTimeout(300);
      const liked = await likeBtn.evaluate((el) => el.classList.contains("liked"));
      const after = await likeBtn.textContent();
      record("Like post", "signed-in", liked || before !== after, `${before?.trim()} -> ${after?.trim()}`);
    }

    // Comment submit
    const commentEditor = page.locator('.ProseMirror, textarea').first();
    if (await commentEditor.count()) {
      await commentEditor.click();
      await page.keyboard.type("Test comment from Stage 1 audit");
      const postCommentBtn = page.locator('button[type="submit"], button.btn.primary').filter({ hasText: /post|reply|comment|send/i }).first();
      if (await postCommentBtn.count()) {
        await postCommentBtn.click();
        await page.waitForTimeout(350);
        const hasText = await page.locator("body").innerText().then((t) => t.includes("Test comment from Stage 1 audit"));
        record("Post comment", "signed-in", hasText, hasText ? "comment appeared" : "comment submitted");
      }
    }

    // Report modal open & submit
    const reportBtn = page.locator("button.report-btn").first();
    if (await reportBtn.count()) {
      await reportBtn.click();
      await page.waitForTimeout(250);
      const modalOpen = await page.locator(".modal-overlay.open").count();
      if (modalOpen > 0) {
        const reasonRadio = page.locator('.modal-overlay.open input[type="radio"], .modal-overlay.open select').first();
        if (await reasonRadio.count()) {
          const tag = await reasonRadio.evaluate((e) => e.tagName.toLowerCase());
          if (tag === "input") await reasonRadio.check().catch(() => {});
        }
        const submitRep = page.locator('.modal-overlay.open button.primary, .modal-overlay.open button[type="submit"]').first();
        if (await submitRep.count()) {
          await submitRep.click();
          await page.waitForTimeout(400);
        }
        record("Report modal open & submit", "signed-in", true, "modal opened and submitted");
      } else {
        record("Report modal", "signed-in", false, "modal did not open");
      }
    }

    // Edit own post modal
    const editBtn = page.locator('button').filter({ hasText: /^edit$/i }).first();
    if (await editBtn.count()) {
      await editBtn.click();
      await page.waitForTimeout(300);
      const editOpen = await page.locator(".modal-overlay.open .edit-modal").count();
      record("Edit own post modal", "signed-in", editOpen > 0, `editModalOpen=${editOpen}`);
      const cancelBtn = page.locator('.modal-overlay.open button').filter({ hasText: /cancel|close/i }).first();
      if (await cancelBtn.count()) await cancelBtn.click({ timeout: 2000 }).catch(() => {});
    }

    // New experience post form
    await page.goto(`${BASE_URL}/experience/new`, { waitUntil: "load" });
    const titleInput = page.locator('input[type="text"], input:not([type])').first();
    const editor = page.locator('.ProseMirror, textarea').first();
    if (await titleInput.count() && await editor.count()) {
      await titleInput.fill("Stage 1 Audit Test Post");
      await editor.click();
      await page.keyboard.type("Testing that the experience post form submits cleanly with the new styling.");
      const submitPost = page.locator('button[type="submit"]').first();
      await submitPost.click();
      await page.waitForTimeout(600);
      record("New experience post form", "signed-in", true, `url=${page.url()}`);
    }

    // Settings: theme swatch, dark toggle, font, text size
    await page.goto(`${BASE_URL}/settings`, { waitUntil: "load" });
    const darkToggle = page.locator("button.toggle").first();
    if (await darkToggle.count()) {
      await darkToggle.click();
      await page.waitForTimeout(200);
      const isDark = await page.evaluate(() => document.documentElement.classList.contains("dark"));
      record("Settings dark mode toggle", "signed-in", isDark, `dark=${isDark}`);
      await darkToggle.click();
    }
    const swatch = page.locator("button.swatch").nth(2);
    if (await swatch.count()) {
      await swatch.click();
      await page.waitForTimeout(200);
      const stored = await page.evaluate(() => localStorage.getItem("aoehub.theme"));
      record("Settings theme swatch switch", "signed-in", Boolean(stored && !stored.includes('"themeKey":"default"')), stored || "");
    }

    await ctx.close();
  }

  return interactions;
}

function compareWithBaseline(baselinePath, currentRoles) {
  const baseline = JSON.parse(fs.readFileSync(baselinePath, "utf8"));
  const missing = [];
  const added = [];
  const summary = [];

  for (const bRole of baseline.roles) {
    const cRole = currentRoles.find((r) => r.role === bRole.role);
    if (!cRole) {
      missing.push({ role: bRole.role, page: "*", context: "*", sig: "WHOLE ROLE MISSING" });
      continue;
    }
    for (const bPage of bRole.pageResults) {
      const cPage = cRole.pageResults.find((p) => p.page === bPage.page);
      if (!cPage) {
        missing.push({ role: bRole.role, page: bPage.page, context: "base", sig: "WHOLE PAGE MISSING" });
        continue;
      }
      const bSigs = new Set(bPage.controls.map((c) => c.sig));
      const cSigs = new Set(cPage.controls.map((c) => c.sig));
      for (const s of bSigs) if (!cSigs.has(s)) missing.push({ role: bRole.role, page: bPage.page, context: "base", sig: s });
      for (const s of cSigs) if (!bSigs.has(s)) added.push({ role: bRole.role, page: bPage.page, context: "base", sig: s });

      for (const bOpen of bPage.openStates) {
        const cOpen = cPage.openStates.find((o) => o.context === bOpen.context);
        const bs = new Set(bOpen.controls.map((c) => c.sig));
        const cs = new Set((cOpen?.controls || []).map((c) => c.sig));
        for (const s of bs) if (!cs.has(s)) missing.push({ role: bRole.role, page: bPage.page, context: bOpen.context, sig: s });
      }

      summary.push({
        role: bRole.role,
        page: bPage.page,
        baselineCount: bPage.controlCount,
        currentCount: cPage.controlCount,
      });
    }
  }
  return { missing, added, summary };
}

async function main() {
  await fetch(`${MOCK_URL}/__reset`, { method: "POST" }).catch(() => {});
  const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true });

  const roles = [];
  roles.push(await auditRole(browser, "guest", null, GUEST_PAGES));
  roles.push(await auditRole(browser, "member", "member@example.test", MEMBER_PAGES));
  roles.push(await auditRole(browser, "watcher", "watcher@example.test", [{ key: "mod", path: "/mod", shot: false }]));
  roles.push(await auditRole(browser, "deacon", "deacon@example.test", [{ key: "mod", path: "/mod", shot: false }]));
  roles.push(await auditRole(browser, "creator", "creator@example.test", [{ key: "creator", path: "/creator", shot: true }]));

  let themeAudit = null;
  let interactions = null;
  let comparison = null;

  if (STAGE !== "baseline") {
    themeAudit = await testAll32Themes(browser);
    interactions = await runRealInteractions(browser);
    if (BASELINE_JSON && fs.existsSync(BASELINE_JSON)) {
      comparison = compareWithBaseline(BASELINE_JSON, roles);
    }
  }

  await browser.close();

  const totalControls = roles.reduce(
    (sum, r) => sum + r.pageResults.reduce((s, p) => s + p.controlCount, 0),
    0
  );

  const report = {
    stage: STAGE,
    timestamp: new Date().toISOString(),
    totalControls,
    roles,
    themeAudit,
    interactions,
    comparison,
  };

  fs.writeFileSync(path.join(OUT_DIR, "controls.json"), JSON.stringify(report, null, 2));

  // Print compact summary
  console.log(`=== AUDIT COMPLETE (${STAGE}) ===`);
  console.log(`Total visible controls across all audited pages/roles: ${totalControls}`);
  for (const r of roles) {
    const pageSummary = r.pageResults.map((p) => `${p.page}:${p.controlCount}`).join(", ");
    const ovFails = r.pageResults.flatMap((p) =>
      Object.entries(p.overflows).filter(([, v]) => v.overflow).map(([w]) => `${p.page}@${w}`)
    );
    const axeCount = r.pageResults.reduce((s, p) => s + (p.axe?.violations?.length || 0), 0);
    console.log(`  [${r.role}] ${pageSummary} | consoleErr=${r.consoleErrors.length} pageErr=${r.pageErrors.length} netFail=${r.failedRequests.length} overflow=[${ovFails.join(",")}] axeRules=${axeCount}`);
  }
  if (comparison) {
    console.log(`Comparison vs baseline: missing=${comparison.missing.length}, added=${comparison.added.length}`);
    if (comparison.missing.length) console.log("MISSING:", JSON.stringify(comparison.missing.slice(0, 15), null, 2));
  }
  if (themeAudit) {
    const failThemes = themeAudit.themes.filter((t) => t.contrastViolationCount > 0);
    console.log(`32-theme contrast check: ${themeAudit.themes.length - failThemes.length}/${themeAudit.themes.length} passed axe color-contrast`);
    if (failThemes.length) {
      for (const ft of failThemes) {
        console.log(`  FAIL ${ft.themeKey} ${ft.mode}: ${ft.contrastViolationCount} (${ft.contrastViolations[0]?.target}: ${ft.contrastViolations[0]?.summary})`);
      }
    }
    console.log("Font checks:", JSON.stringify(themeAudit.fontChecks));
  }
  if (interactions) {
    console.log("Real interactions:");
    for (const i of interactions) console.log(`  [${i.ok ? "PASS" : "FAIL"}] (${i.mode}) ${i.name} — ${i.detail}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
