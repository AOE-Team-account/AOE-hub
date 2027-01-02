import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const { test, expect } = require(path.resolve(process.env.PLAYWRIGHT_MODULE || fileURLToPath(new URL("../../node_modules/playwright", import.meta.url))) + "/test");

const auth = process.env.AOE_TEST_MOCK_AUTH_URL;
const widths = [320, 360, 768, 1440];
const sites = [
  { name: "guest TopBar", path: "/experience", role: null, header: true },
  { name: "signed-in TopBar", path: "/experience", role: "member", header: true },
  { name: "Settings", path: "/settings", role: "member", header: false },
  { name: "moderation", path: "/mod", role: "watcher", header: false },
  { name: "creator", path: "/creator", role: "creator", header: false },
  { name: "creator unlock", path: "/creator/unlock", role: "creator", header: false },
  { name: "onboarding", path: "/onboarding", role: "member", onboarding: true },
];

function languageControls(page) {
  // Other settings comboboxes are native selects.
  return page.getByRole("combobox").and(page.locator(".language-select-button"));
}

function controlFor(page, site) {
  const scope = site.header ? page.getByRole("banner") : page.getByRole("main");
  return scope.getByRole("combobox").and(page.locator(".language-select-button")).filter({ visible: true });
}

async function insideViewport(page, list, label = "") {
  await expect(list).toBeVisible();
  await expect.poll(async () => {
    const box = await list.boundingBox();
    const view = await page.evaluate(() => ({
      width: document.documentElement.clientWidth,
      height: window.innerHeight,
    }));
    if (!box) return "missing";
    const inside = box.x >= -0.5 && box.y >= -0.5 &&
      box.x + box.width <= view.width + 0.5 &&
      box.y + box.height <= view.height + 0.5;
    return inside ? "inside" : JSON.stringify({ label, box, view });
  }).toBe("inside");

  // A menu can have an on-screen box but still be clipped by a parent.
  await expect.poll(() => list.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const points = [
      [r.left + 6, r.top + 6],
      [r.right - 6, r.top + 6],
      [r.left + 6, r.bottom - 6],
      [r.right - 6, r.bottom - 6],
    ];
    return points.every(([x, y]) => {
      const hit = document.elementFromPoint(x, y);
      return !!hit && el.contains(hit);
    });
  })).toBe(true);
}

async function open(page, control) {
  await control.scrollIntoViewIfNeeded();
  await control.click();
  await expect(control).toHaveAttribute("aria-expanded", "true");
  const id = await control.getAttribute("aria-controls");
  const list = page.getByRole("listbox").and(page.locator('[id="' + id + '"]'));
  await expect(list).toBeVisible();
  return list;
}

async function close(page, control) {
  await page.keyboard.press("Escape");
  await expect(control).toHaveAttribute("aria-expanded", "false");
  await expect(control).toBeFocused();
}

async function signIn(context, request, baseURL, role) {
  expect(["127.0.0.1", "localhost"]).toContain(new URL(auth).hostname);
  const response = await request.post(auth + "/auth/v1/token?grant_type=password", {
    data: { email: role + "@example.test", password: "local-test" },
  });
  expect(response.ok()).toBeTruthy();
  const session = await response.json();
  await context.addCookies([{
    name: "sb-127-auth-token",
    value: "base64-" + Buffer.from(JSON.stringify(session)).toString("base64url"),
    url: baseURL,
  }]);
}

async function prepare({ page, context, request, baseURL }, site) {
  test.skip(!!site.role && !auth, "Set AOE_TEST_MOCK_AUTH_URL to run with local mock accounts");
  await context.addInitScript(() => {
    window.__languageCsp = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.__languageCsp.push(event.violatedDirective + " " + event.blockedURI);
    });
  });
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (!["127.0.0.1", "localhost"].includes(url.hostname) && !["data:", "blob:"].includes(url.protocol)) {
      return route.abort();
    }
    if (site.path === "/creator/unlock" && url.pathname.endsWith("/rpc/creator_status") && route.request().method() !== "OPTIONS") {
      const response = await route.fetch();
      const data = await response.json();
      return route.fulfill({ response, json: { ...data, unlocked: false } });
    }
    return route.continue();
  });
  if (site.role) {
    expect(["127.0.0.1", "localhost"]).toContain(new URL(auth).hostname);
    await request.post(auth + "/__reset");
    await signIn(context, request, baseURL, site.role);
  }
  await page.goto(site.path);
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
}

async function setLanguage(page, control, lang) {
  if (lang === "en") return;
  const list = await open(page, control);
  await list.getByRole("option", { name: lang === "he" ? /^עברית/ : /^العربية/ }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", lang);
  await expect(page.locator("html")).toHaveAttribute("dir", lang === "he" || lang === "ar" ? "rtl" : "ltr");
}

test.afterAll(async ({ request }) => {
  if (auth && ["127.0.0.1", "localhost"].includes(new URL(auth).hostname)) {
    await request.post(auth + "/__reset");
  }
});

for (const site of sites) {
  for (const lang of ["en", "he"]) {
    test("language listbox stays in the viewport: " + site.name + ", " + lang, async ({ page, context, request, baseURL }) => {
      test.setTimeout(60000);
      await prepare({ page, context, request, baseURL }, site);

      if (site.onboarding) {
        // Onboarding uses the shared header control only.
        await expect(page.getByRole("main").getByRole("heading", { level: 1 })).toBeVisible();
        await expect(page).toHaveURL(/\/onboarding/);
      }

      const control = site.onboarding
        ? languageControls(page).filter({ visible: true }).first()
        : controlFor(page, site);
      await expect(control).toHaveCount(1);
      await setLanguage(page, control, lang);

      for (const width of widths) {
        await test.step(width + " px", async () => {
          await page.setViewportSize({ width, height: 800 });
          const list = await open(page, control);
          await expect(page.locator("html")).toHaveAttribute("lang", lang);
          await insideViewport(page, list, site.name + " " + lang + " " + width);
          await page.keyboard.press("End");
          await expect(list.getByRole("option").last()).toBeInViewport();
          await expect(page.getByRole("dialog")).toHaveCount(0);
          await page.keyboard.press("Home");
          await expect(list.getByRole("option").first()).toBeInViewport();
          await close(page, control);
        });
      }
      expect(await page.evaluate(() => window.__languageCsp)).toEqual([]);
    });
  }
}

for (const lang of ["en", "he"]) {
  test("open language listbox repositions on resize and scroll: " + lang, async ({ page, context, request, baseURL }) => {
    const site = sites.find((s) => s.name === "moderation");
    await prepare({ page, context, request, baseURL }, site);
    const control = controlFor(page, site);
    await expect(control).toHaveCount(1);
    await setLanguage(page, control, lang);

    await page.setViewportSize({ width: 1440, height: 800 });
    const list = await open(page, control);
    await insideViewport(page, list);
    for (const width of [360, 320, 768, 1440, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await insideViewport(page, list, "resize " + width);
    }

    // Shorten the viewport so the open menu must fit or open upward.
    await page.setViewportSize({ width: 360, height: 360 });
    await insideViewport(page, list, "short viewport");
    await page.evaluate(() => window.scrollBy(0, 80));
    await insideViewport(page, list, "scroll");

    const metrics = await list.evaluate((el) => ({
      maxHeight: parseFloat(getComputedStyle(el).maxHeight),
      overflow: getComputedStyle(el).overflowY,
      height: el.getBoundingClientRect().height,
    }));
    expect(metrics.overflow).toBe("auto");
    expect(metrics.height).toBeLessThanOrEqual(metrics.maxHeight + 1);
    await close(page, control);
  });
}

test("touch screens keep the moderation menu inside the viewport in Arabic", async ({ browser, request, baseURL }) => {
  test.skip(!auth, "Set AOE_TEST_MOCK_AUTH_URL to run with local mock accounts");
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 360, height: 800 },
    isMobile: true,
    hasTouch: true,
    locale: "en-US",
  });
  try {
    const page = await context.newPage();
    const site = sites.find((s) => s.name === "moderation");
    await prepare({ page, context, request, baseURL }, site);
    const control = controlFor(page, site);
    await setLanguage(page, control, "ar");
    await control.tap();
    await insideViewport(page, page.getByRole("listbox"));
  } finally {
    await context.close();
  }
});
