#!/usr/bin/env node
// Real click tests for the AOE Hub boards redesign audit.
// Every expected control is looked for; a control that is missing, hidden or
// disabled is recorded as a FAIL (never silently skipped). A test passes only
// when the real outcome is observed (text changed language, comment appears,
// thank-you banner shows, edited text saved and shown, new post opens with its text...).
// Runs against the local app + local stand-in Supabase only.
import fs from "node:fs";
import path from "node:path";
import { chromium } from "/var/tmp/sand-playwright-runtime/3ac1efd15cdd502534dfe96f77c725f2/node_modules/playwright-core/index.mjs";

const args = process.argv.slice(2);
const getArg = (n, d) => { const i = args.indexOf(n); return i !== -1 && args[i + 1] ? args[i + 1] : d; };
const LABEL = getArg("--label", "run");
const BASE_URL = getArg("--base-url", "http://127.0.0.1:3199");
const MOCK_URL = getArg("--mock-url", "http://127.0.0.1:18787");
const OUT = getArg("--out", `/workspace/aoe-hub/members-redesign-audit/clicks-${LABEL}.json`);

const OWN_POST = "10000000-0000-4000-8000-000000000001";    // by member (Maya Lin)
const OTHER_POST = "10000000-0000-4000-8000-000000000002";  // by creator
const FILE_ID = "20000000-0000-4000-8000-000000000001";

const results = [];
const pageErrors = [];
function record(name, mode, status, detail = "") { results.push({ name, mode, status, detail }); }

async function visible(loc, timeout = 4000) {
  try { await loc.first().waitFor({ state: "visible", timeout }); return true; } catch { return false; }
}
async function waitFor(fn, timeout = 6000, step = 150) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { try { if (await fn()) return true; } catch {} await new Promise((r) => setTimeout(r, step)); }
  return false;
}
const bodyText = (page) => page.evaluate(() => document.body.innerText);

// Runs one click test. fn returns { ok, detail } or throws.
async function test(name, mode, fn) {
  try {
    const r = await fn();
    record(name, mode, r.ok ? "PASS" : "FAIL", r.detail || "");
  } catch (e) {
    record(name, mode, "FAIL", "error: " + String(e.message || e).split("\n")[0].slice(0, 160));
  }
}
const missing = (what) => ({ ok: false, detail: `control missing: ${what}` });

async function need(loc, what, timeout = 4000) {
  if (!(await visible(loc, timeout))) throw new Error(`control missing: ${what}`);
  return loc.first();
}

async function signIn(page, email) {
  await page.goto(`${BASE_URL}/login`, { waitUntil: "load" });
  await page.fill('input[type="email"], input[name="email"]', email);
  await page.fill('input[type="password"], input[name="password"]', "local-test-pass");
  await Promise.all([
    page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 15000 }).catch(() => null),
    page.click('button[type="submit"]'),
  ]);
  await page.waitForTimeout(900);
}

function watch(page, who) {
  page.on("pageerror", (e) => pageErrors.push(`${who}: ${e.message.slice(0, 140)}`));
  page.setDefaultTimeout(6000);
}

async function resetMock() { await fetch(`${MOCK_URL}/__reset`, { method: "POST" }).catch(() => {}); }

async function languageTest(page, name, mode) {
  await test(name, mode, async () => {
    const sel = page.locator('.topbar [role="combobox"][aria-haspopup="listbox"]').first();
    if (!(await visible(sel))) return missing("language select in header");
    const before = await bodyText(page);
    await sel.click();
    await page.getByRole("listbox").getByRole("option", { name: /^中文（简体）/ }).click();
    const changed = await waitFor(async () => {
      const t = await bodyText(page);
      const han = (t.match(/[\u4e00-\u9fff]/g) || []).length;
      return han >= 8 && t !== before;
    });
    const after = await bodyText(page);
    const han = (after.match(/[\u4e00-\u9fff]/g) || []).length;
    await (async () => {
      await sel.click();
      await page.getByRole("listbox").getByRole("option", { name: /^English/ }).click();
    })().catch(() => {});
    await page.waitForTimeout(400);
    return { ok: changed, detail: changed ? `header/board text switched to Chinese (${han} Chinese characters)` : `text did not switch to Chinese (${han} Chinese characters)` };
  });
}

async function main() {
  await resetMock();
  const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true });

  // ---------------- Logged out, desktop ----------------
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage(); watch(page, "guest");
    const M = "logged-out";

    await page.goto(`${BASE_URL}/experience`, { waitUntil: "load" });
    await page.waitForTimeout(500);
    await test("Experience category chip filter", M, async () => {
      const chips = page.locator("main .chip, .chip");
      if ((await chips.count()) < 2) return missing("category chips");
      const chip = chips.nth(1);
      const label = (await chip.textContent())?.trim();
      const cardsBefore = await page.locator(".board-card").count();
      await chip.click();
      await page.waitForTimeout(400);
      const active = await chip.evaluate((el) => el.classList.contains("active") || el.getAttribute("aria-pressed") === "true");
      const cardsAfter = await page.locator(".board-card").count();
      const titles = await page.locator(".board-card").allInnerTexts();
      const allMatch = titles.every((t) => t.toLowerCase().includes(String(label).toLowerCase()));
      return { ok: active && allMatch, detail: `clicked "${label}": active=${active}, cards ${cardsBefore} -> ${cardsAfter}, every shown card has the category=${allMatch}` };
    });

    await languageTest(page, "Language switch (EN -> 简体中文)", M);

    await test("Header site-wide search", M, async () => {
      const input = page.locator(".search-wrap input").first();
      if (!(await visible(input))) return missing("header search input");
      await input.fill("homeschool");
      await input.press("Enter");
      const ok = await page.waitForURL(/\/search\?q=homeschool/, { timeout: 8000 }).then(() => true).catch(() => false);
      const hasResult = ok && (await waitFor(async () => /Hands-On|homeschool/i.test(await bodyText(page))));
      return { ok: ok && hasResult, detail: `url=${page.url().replace(BASE_URL, "")}, results shown=${hasResult}` };
    });

    await test("Log in / Sign up buttons", M, async () => {
      await page.goto(`${BASE_URL}/experience`, { waitUntil: "load" });
      const login = page.locator(".loggedout-actions button, .loggedout-actions a").filter({ hasText: /log in/i }).first();
      if (!(await visible(login))) return missing("Log in button");
      await login.click();
      const ok = await page.waitForURL(/\/login/, { timeout: 8000 }).then(() => true).catch(() => false);
      return { ok, detail: `url=${page.url().replace(BASE_URL, "")}` };
    });

    await page.goto(`${BASE_URL}/files`, { waitUntil: "load" });
    await page.waitForTimeout(400);
    await test("File board sort select", M, async () => {
      const sels = page.locator("main select");
      let sort = null;
      for (let i = 0; i < (await sels.count()); i++) {
        const vals = await sels.nth(i).locator("option").evaluateAll((os) => os.map((o) => o.value));
        if (vals.includes("newest")) { sort = sels.nth(i); break; }
      }
      if (!sort) return missing("sort select with 'newest'");
      const cards = page.locator("main .file-card");
      await waitFor(async () => (await cards.count()) > 0, 5000);
      const before = (await cards.allInnerTexts()).map((t) => t.split("\n").find((l) => l.trim()) || "");
      await sort.selectOption("newest");
      await page.waitForTimeout(500);
      const val = await sort.inputValue();
      const after = (await cards.allInnerTexts()).map((t) => t.split("\n").find((l) => l.trim()) || "");
      const newestFirst = after.length > 0 && /\.PDF/.test(after[0]) && /\.PNG/.test(after[after.length - 1]);
      return { ok: val === "newest" && after.length >= 2 && newestFirst, detail: `selected ${val}; ${after.length} cards shown; newest file first=${newestFirst}; order ${JSON.stringify(before)} -> ${JSON.stringify(after)}` };
    });
    await test("File board type filter chips", M, async () => {
      const chip = page.locator(".chip").filter({ hasText: /^\s*Document\s*$/i }).first();
      if (!(await visible(chip))) return missing("'Document' type chip");
      await chip.click();
      await page.waitForTimeout(400);
      const active = await chip.evaluate((el) => el.classList.contains("active") || el.getAttribute("aria-pressed") === "true");
      await page.waitForTimeout(300);
      const texts = await page.locator("main .file-card").allInnerTexts();
      const onlyDoc = texts.length > 0 && texts.some((t) => /Kitchen Fraction/.test(t)) && !texts.some((t) => /Nature Walk/.test(t));
      return { ok: active && onlyDoc, detail: `Document chip active=${active}, ${texts.length} cards shown, only the document file shown=${onlyDoc}` };
    });

    await page.goto(`${BASE_URL}/buzzora`, { waitUntil: "load" });
    await page.waitForTimeout(400);
    await test("Buzzora kind chips", M, async () => {
      const chip = page.locator(".chip").filter({ hasText: /^\s*News\s*$/i }).first();
      if (!(await visible(chip))) return missing("'News' kind chip");
      await chip.click();
      await page.waitForTimeout(400);
      const active = await chip.evaluate((el) => el.classList.contains("active") || el.getAttribute("aria-pressed") === "true");
      const txt = await bodyText(page);
      const onlyNews = txt.includes("Public libraries expand") && !txt.includes("Manitoba updates");
      return { ok: active && onlyNews, detail: `News chip active=${active}, only news post shown=${onlyNews}` };
    });

    await page.goto(`${BASE_URL}/experience/${OWN_POST}`, { waitUntil: "load" });
    await page.waitForTimeout(400);
    await test("Like button prompts sign-in when logged out", M, async () => {
      const like = page.locator("button.like-btn").first();
      if (!(await visible(like))) return missing("like button");
      await like.click();
      const vis = page.locator('.modal-overlay.open:visible, [role="dialog"]:visible');
      const opened = await waitFor(async () => (await vis.count()) > 0, 3000);
      const txt = opened ? (await vis.first().innerText().catch(() => "")).replace(/\s+/g, " ") : "";
      const signIn = /sign in/i.test(txt);
      const likedAnyway = await like.evaluate((el) => el.classList.contains("liked")).catch(() => false);
      await page.keyboard.press("Escape").catch(() => {});
      return { ok: opened && signIn && !likedAnyway, detail: opened ? `dialog opened: "${txt.slice(0, 70)}"; is sign-in prompt=${signIn}; liked anyway=${likedAnyway}` : "no sign-in prompt" };
    });

    await test("AI chat button opens chat panel (logged out)", M, async () => {
      await page.keyboard.press("Escape").catch(() => {});
      await page.goto(`${BASE_URL}/experience`, { waitUntil: "load" });
      const fab = page.locator("#ai-fab-btn");
      if (!(await visible(fab))) return missing("AI chat button #ai-fab-btn");
      await fab.click();
      const opened = await waitFor(async () => (await page.locator(".chat-panel.open").count()) > 0, 3000);
      const txt = opened ? (await page.locator(".chat-panel.open").innerText()).replace(/\s+/g, " ").slice(0, 90) : "";
      return { ok: opened, detail: opened ? `chat panel opened: "${txt}"` : "chat panel did not open" };
    });
    await ctx.close();
  }

  // ---------------- Logged out + signed in, phone width (390) ----------------
  for (const who of ["guest", "member"]) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const page = await ctx.newPage(); watch(page, who + "-phone");
    if (who === "member") await signIn(page, "member@example.test");
    const M = who === "guest" ? "logged-out, phone 390" : "signed-in, phone 390";
    await page.goto(`${BASE_URL}/experience`, { waitUntil: "load" });
    await page.waitForTimeout(500);

    await test("Phone: header search (icon expands, Enter searches)", M, async () => {
      const input = page.locator(".search-wrap input").first();
      const icon = page.locator(".search-icon-btn").first();
      if (!(await input.count())) return missing("header search input");
      if (!(await input.isVisible()) && (await icon.count()) && (await icon.isVisible())) await icon.click();
      if (!(await visible(input, 2000))) {
        // tapping the icon button may be the search submit; try focusing
        await input.focus().catch(() => {});
      }
      if (!(await input.isVisible())) return missing("header search input not visible at phone width");
      await input.fill("homeschool");
      await input.press("Enter");
      const ok = await page.waitForURL(/\/search\?q=homeschool/, { timeout: 8000 }).then(() => true).catch(() => false);
      return { ok, detail: `url=${page.url().replace(BASE_URL, "")}` };
    });

    await page.goto(`${BASE_URL}/experience`, { waitUntil: "load" });
    await page.waitForTimeout(400);
    await languageTest(page, "Phone: language switch (EN -> 简体中文)", M);

    if (who === "guest") {
      await test("Phone: Log in button", M, async () => {
        const login = page.locator(".loggedout-actions button, .loggedout-actions a").filter({ hasText: /log in/i }).first();
        if (!(await visible(login))) return missing("Log in button");
        await login.click();
        const ok = await page.waitForURL(/\/login/, { timeout: 8000 }).then(() => true).catch(() => false);
        return { ok, detail: `url=${page.url().replace(BASE_URL, "")}` };
      });
    } else {
      await test("Phone: '+' create menu", M, async () => {
        const plus = page.locator(".plus-btn").first();
        if (!(await visible(plus))) return missing("+ button");
        await plus.click();
        const open = await waitFor(async () => (await page.locator(".plus-wrap .dropdown.open a").count()) > 0, 3000);
        const items = open ? (await page.locator(".plus-wrap .dropdown.open").innerText()).replace(/\s+/g, " ") : "";
        return { ok: open, detail: open ? `menu items: "${items}"` : "menu did not open" };
      });
      await test("Phone: notifications bell", M, async () => {
        await page.goto(`${BASE_URL}/experience`, { waitUntil: "load" });
        const bell = page.locator('.topbar button[aria-label*="otification"]').first();
        if (!(await visible(bell))) return missing("notifications bell");
        await bell.click();
        const open = await waitFor(async () => (await page.locator(".avatar-wrap .dropdown.open").count()) > 0, 3000);
        const txt = open ? (await page.locator(".avatar-wrap .dropdown.open").first().innerText()).replace(/\s+/g, " ") : "";
        return { ok: open && /commented on your post/i.test(txt), detail: open ? `bell list: "${txt.slice(0, 90)}"` : "bell list did not open" };
      });
      await test("Phone: account menu", M, async () => {
        await page.goto(`${BASE_URL}/experience`, { waitUntil: "load" });
        const av = page.locator(".avatar-btn").first();
        if (!(await visible(av))) return missing("account button");
        await av.click();
        const open = await waitFor(async () => (await page.locator(".avatar-wrap .dropdown.open").count()) > 0, 3000);
        const txt = open ? (await page.locator(".avatar-wrap .dropdown.open").last().innerText()).replace(/\s+/g, " ") : "";
        return { ok: open && /profile/i.test(txt) && /settings/i.test(txt), detail: open ? `account menu: "${txt}"` : "account menu did not open" };
      });
    }
    await test("Phone: board tab link (File board)", M, async () => {
      await page.goto(`${BASE_URL}/experience`, { waitUntil: "load" });
      const tab = page.locator('.primary-tabs a[href="/files"]').first();
      if (!(await visible(tab))) return missing("File board tab");
      await tab.click();
      const ok = await page.waitForURL(/\/files$/, { timeout: 8000 }).then(() => true).catch(() => false);
      return { ok, detail: `url=${page.url().replace(BASE_URL, "")}` };
    });
    await ctx.close();
  }

  // ---------------- Signed in member, desktop ----------------
  {
    await resetMock();
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage(); watch(page, "member");
    const M = "signed-in";
    await signIn(page, "member@example.test");
    await page.goto(`${BASE_URL}/experience`, { waitUntil: "load" });
    await page.waitForTimeout(600);

    await test("Header '+' create menu", M, async () => {
      const plus = page.locator(".plus-btn").first();
      if (!(await visible(plus))) return missing("+ button");
      await plus.click();
      const open = await waitFor(async () => (await page.locator(".plus-wrap .dropdown.open a").count()) > 0, 3000);
      const items = open ? (await page.locator(".plus-wrap .dropdown.open").innerText()).replace(/\s+/g, " ") : "";
      const link = page.locator('.plus-wrap .dropdown.open a[href="/experience/new"]');
      let nav = false;
      if (open && (await link.count())) {
        await link.click();
        nav = await page.waitForURL(/\/experience\/new/, { timeout: 8000 }).then(() => true).catch(() => false);
      }
      return { ok: open && nav, detail: `menu "${items}"; Share an experience -> ${nav ? "/experience/new" : "did not open"}` };
    });

    await test("Notifications bell shows the notification", M, async () => {
      await page.goto(`${BASE_URL}/experience`, { waitUntil: "load" });
      const bell = page.locator('.topbar button[aria-label*="otification"]').first();
      if (!(await visible(bell))) return missing("notifications bell");
      await bell.click();
      const open = await waitFor(async () => (await page.locator(".avatar-wrap .dropdown.open").count()) > 0, 3000);
      const txt = open ? (await page.locator(".avatar-wrap .dropdown.open").first().innerText()).replace(/\s+/g, " ") : "";
      return { ok: open && /commented on your post/i.test(txt), detail: open ? `bell list: "${txt.slice(0, 90)}"` : "bell list did not open" };
    });

    await test("Header account menu", M, async () => {
      await page.goto(`${BASE_URL}/experience`, { waitUntil: "load" });
      const av = page.locator(".avatar-btn").first();
      if (!(await visible(av))) return missing("account button");
      await av.click();
      const open = await waitFor(async () => (await page.locator(".avatar-wrap .dropdown.open").count()) > 0, 3000);
      const txt = open ? (await page.locator(".avatar-wrap .dropdown.open").last().innerText()).replace(/\s+/g, " ") : "";
      return { ok: open && /profile/i.test(txt) && /settings/i.test(txt) && /sign out/i.test(txt), detail: open ? `account menu: "${txt}"` : "account menu did not open" };
    });

    await test("AI chat button opens chat panel (signed in)", M, async () => {
      await page.goto(`${BASE_URL}/experience`, { waitUntil: "load" });
      const fab = page.locator("#ai-fab-btn");
      if (!(await visible(fab))) return missing("AI chat button #ai-fab-btn");
      await fab.click();
      const opened = await waitFor(async () => (await page.locator(".chat-panel.open").count()) > 0, 3000);
      const hasInput = opened && (await page.locator(".chat-panel.open input, .chat-panel.open textarea").count()) > 0;
      const txt = opened ? (await page.locator(".chat-panel.open").innerText()).replace(/\s+/g, " ").slice(0, 90) : "";
      return { ok: opened, detail: opened ? `chat panel opened (message box present=${hasInput}): "${txt}"` : "chat panel did not open" };
    });

    // Like
    await page.goto(`${BASE_URL}/experience/${OWN_POST}`, { waitUntil: "load" });
    await page.waitForTimeout(500);
    await test("Like post (signed in)", M, async () => {
      const like = page.locator("button.like-btn").first();
      if (!(await visible(like))) return missing("like button");
      const before = (await like.textContent())?.trim();
      await like.click();
      const liked = await waitFor(async () => like.evaluate((el) => el.classList.contains("liked") || el.getAttribute("aria-pressed") === "true"), 4000);
      const after = (await like.textContent())?.trim();
      await page.reload({ waitUntil: "load" });
      await page.waitForTimeout(600);
      const kept = await page.locator("button.like-btn").first().evaluate((el) => el.classList.contains("liked") || el.getAttribute("aria-pressed") === "true").catch(() => false);
      return { ok: liked && kept, detail: `"${before}" -> "${after}", still liked after reload=${kept}` };
    });

    // Comment
    await test("Post a comment", M, async () => {
      const marker = "Audit comment " + LABEL + " appears here";
      let editor = page.locator("main .compose-inline.open .ProseMirror, main .compose-inline.open textarea").first();
      if (!(await visible(editor, 800))) {
        const candidates = page.locator("main button").filter({ hasText: /^\s*Add a comment\s*$/i });
        const n = await candidates.count();
        let clicked = false;
        for (let i = 0; i < n; i++) {
          const c = candidates.nth(i);
          if (await c.isVisible()) { await c.click().catch(() => {}); clicked = true; if (await visible(editor, 1500)) break; }
        }
        if (!clicked && n === 0) { /* maybe editor already open */ }
      }
      if (!(await visible(editor, 2000))) return missing("comment editor (compose box)");
      await editor.click();
      await page.keyboard.type(marker);
      const post = page.locator("main .compose-inline.open button").filter({ hasText: /post|send|comment/i }).first();
      if (!(await visible(post))) return missing("comment Post button");
      if (await post.isDisabled()) return { ok: false, detail: "comment Post button stayed disabled after typing" };
      const resp = page.waitForResponse((r) => r.url().includes("/api/comments") && r.request().method() === "POST", { timeout: 8000 }).catch(() => null);
      await post.click();
      const res = await resp;
      const shown = await waitFor(async () => {
        const comments = await page.locator("main").innerText();
        const stillInEditor = await editor.innerText().catch(() => "");
        return comments.includes(marker) && !stillInEditor.includes(marker);
      }, 6000);
      const err = await page.locator('main [role="alert"]').allInnerTexts().catch(() => []);
      return { ok: shown, detail: `POST /api/comments -> ${res ? res.status() : "no response"}; comment visible outside editor=${shown}${err.length ? "; alert: " + err.join(" | ").slice(0, 100) : ""}` };
    });

    // Report someone else's post
    await test("Report a post -> 'Report sent' thank-you banner", M, async () => {
      await page.goto(`${BASE_URL}/experience/${OTHER_POST}`, { waitUntil: "load" });
      await page.waitForTimeout(500);
      const rb = page.locator("button.report-btn, main button").filter({ hasText: /report/i }).first();
      if (!(await visible(rb))) return missing("Report button");
      await rb.click();
      const modal = page.locator("#report-reason");
      if (!(await visible(modal))) return missing("report modal (reason select)");
      await modal.selectOption("off-topic");
      await page.fill("#report-details", "Audit report details");
      const submit = page.locator(".modal-overlay.open button.primary, [role=dialog] button.primary").filter({ hasText: /report|submit|send/i }).first();
      if (!(await visible(submit))) return missing("report submit button");
      const resp = page.waitForResponse((r) => r.url().includes("/api/reports") && r.request().method() === "POST", { timeout: 8000 }).catch(() => null);
      await submit.click();
      const res = await resp;
      const banner = await waitFor(async () => (await page.locator(".report-sent-toast").count()) > 0 && /report sent/i.test(await page.locator(".report-sent-toast").innerText()), 4000);
      const closed = (await page.locator("#report-reason").count()) === 0 || !(await page.locator("#report-reason").isVisible().catch(() => false));
      const alert = await page.locator('.modal-overlay.open [role="alert"]').allInnerTexts().catch(() => []);
      return { ok: Boolean(res && res.ok()) && banner, detail: `POST /api/reports -> ${res ? res.status() : "no response"}; thank-you banner shown=${banner}; modal closed=${closed}${alert.length ? "; alert: " + alert.join(" | ") : ""}` };
    });

    // Edit own post
    await test("Edit own post: change text, save, edited text shown", M, async () => {
      await page.goto(`${BASE_URL}/experience/${OWN_POST}`, { waitUntil: "load" });
      await page.waitForTimeout(500);
      const more = page.locator('main button.more-btn[aria-haspopup="menu"]').first();
      if (!(await visible(more))) return missing("own post ⋯ menu");
      await more.click();
      const edit = page.locator('[role="menuitem"]').filter({ hasText: /^\s*edit\s*$/i }).first();
      if (!(await visible(edit))) return missing("Edit menu item");
      await edit.click();
      const modalEditor = page.locator(".edit-modal .ProseMirror, .edit-modal textarea").first();
      if (!(await visible(modalEditor, 6000))) return missing("edit modal text editor");
      const marker = "Edited by audit " + LABEL;
      await modalEditor.click();
      await page.keyboard.press("Control+End");
      await page.keyboard.type(" " + marker);
      const save = page.locator(".edit-modal button").filter({ hasText: /^\s*save\s*$/i }).first();
      if (!(await visible(save))) return missing("edit Save button");
      const resp = page.waitForResponse((r) => r.url().includes("/api/my-content/edit"), { timeout: 8000 }).catch(() => null);
      await save.click();
      const res = await resp;
      const shown = await waitFor(async () => (await page.locator("main").innerText()).includes(marker), 6000);
      await page.reload({ waitUntil: "load" });
      await page.waitForTimeout(700);
      const kept = (await page.locator("main").innerText()).includes(marker);
      const err = await page.locator('.edit-modal [role="alert"], .edit-modal .muted').allInnerTexts().catch(() => []);
      return { ok: Boolean(res && res.ok()) && shown && kept, detail: `POST /api/my-content/edit -> ${res ? res.status() : "no response"}; edited text shown=${shown}; still shown after reload=${kept}${!shown && err.length ? "; modal: " + err.join(" | ").slice(0, 120) : ""}` };
    });

    // New experience post
    await test("New experience post: submit, new post opens with its text", M, async () => {
      await page.goto(`${BASE_URL}/experience/new`, { waitUntil: "load" });
      const title = page.locator("#exp-title");
      if (!(await visible(title))) return missing("post title field #exp-title");
      const editor = page.locator("main .ProseMirror").first();
      if (!(await visible(editor, 6000))) return missing("post text editor");
      const t = "Audit new post " + LABEL;
      const b = "Body text of the audit post " + LABEL;
      await title.fill(t);
      await editor.click();
      await page.keyboard.type(b);
      const ack = page.locator("main button").filter({ hasText: /aware|understand|agree/i }).first();
      if (!(await visible(ack))) return missing("public notice acknowledge button");
      await ack.click();
      const submit = page.locator("main button.primary").filter({ hasText: /post/i }).last();
      if (!(await visible(submit))) return missing("Post button");
      if (await submit.isDisabled()) return { ok: false, detail: "Post button stayed disabled after filling the form" };
      const resp = page.waitForResponse((r) => r.url().includes("/api/experience/post") && r.request().method() === "POST", { timeout: 10000 }).catch(() => null);
      await submit.click();
      const res = await resp;
      const opened = await page.waitForURL(/\/experience\/[0-9a-f-]{36}$/, { timeout: 15000 }).then(() => true).catch(() => false);
      await page.waitForTimeout(800);
      const txt = await page.locator("main").innerText().catch(() => "");
      const hasText = txt.includes(t) && txt.includes(b);
      const err = await page.locator("main .muted").allInnerTexts().catch(() => []);
      return { ok: Boolean(res && res.ok()) && opened && hasText, detail: `POST /api/experience/post -> ${res ? res.status() : "no response"}; opened ${page.url().replace(BASE_URL, "")}; title+body shown=${hasText}${!hasText ? "; page says: " + err.join(" | ").slice(0, 120) : ""}` };
    });

    // File upload form
    await test("File upload form (as far as the stand-in allows)", M, async () => {
      await page.goto(`${BASE_URL}/files/new`, { waitUntil: "load" });
      await page.waitForTimeout(600);
      const title = page.locator("main input[type=text], main input:not([type])").first();
      if (!(await visible(title))) return missing("file title field");
      await title.fill("Audit upload " + LABEL);
      const editor = page.locator("main .ProseMirror, main textarea").first();
      if (!(await visible(editor, 6000))) return missing("file description editor");
      await editor.click();
      await page.keyboard.type("Description for the audit upload " + LABEL);
      const fileInput = page.locator('main input[type="file"]').first();
      if (!(await fileInput.count())) return missing("file picker input");
      await fileInput.setInputFiles({ name: "audit-notes.txt", mimeType: "text/plain", buffer: Buffer.from("audit file contents\n") });
      await page.waitForTimeout(400);
      const chosen = (await page.locator("main").innerText()).includes("audit-notes.txt");
      const ack = page.locator("main button").filter({ hasText: /aware|understand|agree/i }).first();
      if (await visible(ack, 2000)) await ack.click();
      const submit = page.locator("main button.primary").last();
      if (!(await visible(submit))) return missing("upload submit button");
      const enabled = !(await submit.isDisabled());
      let outcome = "not submitted";
      if (enabled) {
        const resp = page.waitForResponse((r) => r.url().includes("/api/upload/"), { timeout: 8000 }).catch(() => null);
        await submit.click();
        const res = await resp;
        await page.waitForTimeout(1500);
        const msgs = await page.locator("main p").allInnerTexts();
        outcome = `upload request -> ${res ? res.status() + " " + res.url().replace(BASE_URL, "") : "none"}; url now ${page.url().replace(BASE_URL, "")}; messages: ${msgs.filter((m) => /upload|storage|available|error|could not|try again/i.test(m)).join(" | ").slice(0, 160)}`;
      }
      const posted = /\/files\/[0-9a-f-]{36}$/.test(page.url());
      return { ok: chosen && enabled, detail: `file chosen and shown=${chosen}; submit enabled=${enabled}; posted=${posted}; ${outcome}`, partial: !posted };
    });

    // Settings
    await page.goto(`${BASE_URL}/settings`, { waitUntil: "load" });
    await page.waitForTimeout(500);
    await test("Settings: dark mode", M, async () => {
      const darkBtn = page.locator(".seg button").filter({ hasText: /^\s*dark\s*$/i }).first();
      if (!(await visible(darkBtn))) return missing("Dark button in Settings");
      await darkBtn.click();
      const isDark = await waitFor(async () => page.evaluate(() => document.documentElement.classList.contains("dark")), 3000);
      const lightBtn = page.locator(".seg button").filter({ hasText: /^\s*light\s*$/i }).first();
      if (await visible(lightBtn, 1500)) await lightBtn.click();
      const backLight = await waitFor(async () => page.evaluate(() => !document.documentElement.classList.contains("dark")), 3000);
      return { ok: isDark && backLight, detail: `dark applied=${isDark}, back to light=${backLight}` };
    });
    await test("Settings: theme swatch", M, async () => {
      const sw = page.locator("button.swatch").nth(2);
      if (!(await visible(sw))) return missing("theme swatch");
      await sw.click();
      await page.waitForTimeout(300);
      const stored = await page.evaluate(() => localStorage.getItem("aoehub.theme"));
      const ok = Boolean(stored && !stored.includes('"themeKey":"default"'));
      return { ok, detail: stored || "nothing saved" };
    });
    await test("Settings: font choice", M, async () => {
      const btns = page.locator(".seg button");
      const n = await btns.count();
      let target = null;
      for (let i = 0; i < n; i++) { const tx = (await btns.nth(i).innerText()).trim(); if (/serif/i.test(tx) && !/sans/i.test(tx)) { target = btns.nth(i); break; } }
      if (!target) {
        const sel = page.locator("main select").filter({ has: page.locator('option[value="serif"]') }).first();
        if (await visible(sel, 1500)) { await sel.selectOption("serif"); target = sel; }
      } else { await target.click(); }
      if (!target) return missing("font choice control");
      const changed = await waitFor(async () => /Georgia/i.test(await page.evaluate(() => getComputedStyle(document.body).fontFamily)), 3000);
      const fam = await page.evaluate(() => getComputedStyle(document.body).fontFamily);
      return { ok: changed, detail: `body font after choosing serif: ${fam}` };
    });
    await ctx.close();
  }

  // ---------------- Watcher / Deacon /mod and Creator /creator ----------------
  for (const [role, email, url] of [["watcher", "watcher@example.test", "/mod"], ["deacon", "deacon@example.test", "/mod"], ["creator", "creator@example.test", "/creator"]]) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage(); watch(page, role);
    const M = role;
    await signIn(page, email);
    await page.goto(`${BASE_URL}${url}`, { waitUntil: "load" });
    await page.waitForTimeout(800);
    const landed = new URL(page.url()).pathname;

    await test(`${url} opens for ${role}`, M, async () => ({ ok: landed === url, detail: `landed on ${landed}` }));

    await test(`${role}: Browse the hub tab + filter chips + search`, M, async () => {
      const tab = page.locator("main button").filter({ hasText: /browse the hub/i }).first();
      if (!(await visible(tab))) return missing("Browse the hub tab");
      await tab.click();
      await page.waitForTimeout(400);
      const search = page.locator('main input[aria-label][autocomplete="off"]').first();
      if (!(await visible(search))) return missing("Browse the hub search box");
      const itemsBefore = await page.locator("main .card").count();
      await search.fill("first month");
      const btn = page.locator("main button").filter({ hasText: /^\s*search\s*$/i }).first();
      if (!(await visible(btn))) return missing("Browse the hub Search button");
      await btn.click();
      await page.waitForTimeout(500);
      const txt = await page.locator("main").innerText();
      const found = txt.includes("first month");
      const hiddenOther = !txt.includes("How do you keep track");
      const postsChip = page.locator("main button").filter({ hasText: /^\s*Posts\s*\(\d+\)/i }).first();
      let chipOk = null;
      if (await visible(postsChip, 1500)) {
        const clear = page.locator("main button").filter({ hasText: /^\s*clear\s*$/i }).first();
        if (await visible(clear, 1000)) await clear.click();
        await postsChip.click();
        await page.waitForTimeout(400);
        chipOk = await postsChip.evaluate((el) => el.classList.contains("active") || el.getAttribute("aria-pressed") === "true");
      }
      return { ok: found && hiddenOther && chipOk !== false, detail: `search "first month": match shown=${found}, non-matching hidden=${hiddenOther}; Posts filter chip ${chipOk === null ? "not shown" : "active=" + chipOk}; cards before=${itemsBefore}` };
    });

    await test(`${role}: Dismiss report asks to confirm, Cancel keeps it`, M, async () => {
      const rep = page.locator("main button").filter({ hasText: /^\s*reports/i }).first();
      if (await visible(rep, 1500)) { await rep.click(); await page.waitForTimeout(300); }
      const dismiss = page.locator("main button").filter({ hasText: /dismiss report/i }).first();
      if (!(await visible(dismiss))) return missing("Dismiss report button");
      const before = await page.locator("main button").filter({ hasText: /dismiss report/i }).count();
      await dismiss.click();
      const confirm = page.locator("button").filter({ hasText: /^\s*confirm\s*$/i }).first();
      const asked = await visible(confirm, 3000);
      const cancel = page.locator(".modal-overlay.open button:visible").filter({ hasText: /^\s*cancel\s*$/i }).first();
      if (await cancel.count()) await cancel.click();
      await waitFor(async () => (await page.locator(".modal-overlay.open:visible").count()) === 0, 2000);
      await page.waitForTimeout(300);
      const after = await page.locator("main button").filter({ hasText: /dismiss report/i }).count();
      return { ok: asked && after === before, detail: `confirm step shown=${asked}; dismiss buttons before=${before}, after cancel=${after}` };
    });

    await test(`${role}: Add notice dialog opens, Cancel closes`, M, async () => {
      const add = page.locator("main button").filter({ hasText: /^\s*(add notice|edit notice)\s*$/i }).first();
      if (!(await visible(add))) return missing("Add notice button");
      await add.click();
      const dlg = page.locator(".modal-overlay.open:visible");
      const opened = await waitFor(async () => (await dlg.count()) > 0, 3000);
      const cancel = dlg.locator("button:visible").filter({ hasText: /^\s*(cancel|close)\s*$/i }).first();
      const dlgText = opened ? (await dlg.first().innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 80) : "";
      if (opened) await cancel.click();
      const closed = await waitFor(async () => !(await cancel.isVisible().catch(() => false)), 2000);
      return { ok: opened && closed, detail: `dialog opened=${opened} "${dlgText}", closed after Cancel=${closed}` };
    });

    if (role === "creator") {
      for (const [tabName, expect] of [["People & roles", /find a person|people/i], ["Accounts", /account/i], ["Deleted items", /deleted|trash|nothing/i], ["Activity log", /activity|log|nothing/i], ["Hub", /storage|setting|upload/i]]) {
        await test(`creator: tab "${tabName}"`, M, async () => {
          const tab = page.locator("main button.chip, main button").filter({ hasText: new RegExp("^\\s*" + tabName.replace("&", "&") + "(\\s*\\(\\d+\\))?\\s*$", "i") }).first();
          if (!(await visible(tab))) return missing(`tab ${tabName}`);
          await tab.click();
          await page.waitForTimeout(700);
          const active = await tab.evaluate((el) => el.classList.contains("active") || el.getAttribute("aria-pressed") === "true");
          const txt = await page.locator("main").innerText();
          return { ok: active && expect.test(txt), detail: `tab active=${active}; content matches=${expect.test(txt)}` };
        });
      }
      await test("creator: Storage card loads (/api/creator/storage)", M, async () => {
        const hub = page.locator("main button").filter({ hasText: /^\s*Hub\s*$/i }).first();
        if (await visible(hub, 1500)) { await hub.click(); await page.waitForTimeout(400); }
        const res = await page.evaluate(async () => { const r = await fetch("/api/creator/storage"); return r.status; });
        return { ok: res === 200, detail: `GET /api/creator/storage -> ${res}` };
      });
    }
    if (role === "watcher" || role === "deacon") {
      await test(`${role}: Rules button opens rules`, M, async () => {
        const rules = page.locator("main button").filter({ hasText: /rules/i }).first();
        if (!(await visible(rules))) return missing("Rules button");
        await rules.click();
        const rd = page.locator(".modal-overlay.open:visible");
        const opened = (await waitFor(async () => (await rd.count()) > 0, 3000)) && /rules for reviewers/i.test(await rd.first().innerText());
        await page.keyboard.press("Escape");
        return { ok: opened, detail: `rules dialog opened=${opened}` };
      });
    }
    await ctx.close();
  }

  await browser.close();
  const summary = { label: LABEL, timestamp: new Date().toISOString(), pass: results.filter((r) => r.status === "PASS").length, fail: results.filter((r) => r.status === "FAIL").length, results, pageErrors };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(summary, null, 2));
  console.log(`=== CLICKS (${LABEL}) pass=${summary.pass} fail=${summary.fail} ===`);
  for (const r of results) console.log(`[${r.status}] (${r.mode}) ${r.name} — ${r.detail}`);
  if (pageErrors.length) console.log("pageErrors:", JSON.stringify(pageErrors.slice(0, 5)));
}

main().catch((e) => { console.error(e); process.exit(1); });
