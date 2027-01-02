import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const { test, expect } = require(path.resolve(process.env.PLAYWRIGHT_MODULE || fileURLToPath(new URL("../../node_modules/playwright", import.meta.url))) + "/test");

// The header language control is the only combobox in the app header.
const combo = (page) => page.getByRole("banner").getByRole("combobox").filter({ visible: true });
const list = (page) => page.getByRole("listbox");
const dialog = (page) => page.getByRole("dialog");

test.beforeEach(async ({ page, context }) => {
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || ["data:", "blob:"].includes(url.protocol)) {
      return route.continue();
    }
    return route.abort();
  });
  await page.goto("/experience");
  await expect(combo(page)).toHaveAccessibleName("Language — English");
  await combo(page).click();
  await expect(list(page).getByRole("option", { name: /^Suomi/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(list(page)).toBeHidden();
});

async function mouseChoose(page, name, control = combo(page)) {
  await control.click();
  const options = list(page).getByRole("option", { name });
  await options.click();
}

async function keyboardChoose(page, name, key = "Enter", control = combo(page)) {
  await control.focus();
  await page.keyboard.press("Enter");
  await expect(control).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Home");
  const options = list(page).getByRole("option");
  const target = list(page).getByRole("option", { name });
  await expect(target).toBeVisible();
  const id = await target.getAttribute("id");
  const count = await options.count();
  for (let i = 0; i < count; i++) {
    if ((await control.getAttribute("aria-activedescendant")) === id) break;
    await page.keyboard.press("ArrowDown");
  }
  await expect(control).toHaveAttribute("aria-activedescendant", id);
  await page.keyboard.press(key);
}

const navigation = [
  { name: "End from English", initial: null, keys: ["End"] },
  { name: "End from Finnish", initial: /^Suomi/, keys: ["End"] },
  { name: "Down from the last language", initial: "last", keys: ["ArrowDown"] },
  { name: "Down from the last language in an open list", initial: "last", keys: ["Enter", "ArrowDown"] },
  { name: "PageDown from English", initial: null, keys: ["PageDown", "PageDown", "PageDown"] },
  { name: "PageDown from the last language", initial: "last", keys: ["PageDown"] },
  { name: "typing +", initial: null, keys: ["+"] },
  { name: "typing + twice in Finnish", initial: /^Suomi/, keys: ["+", "+"] },
  { name: "Space, End, Escape", initial: null, keys: ["Space", "End", "Escape"] },
  { name: "typing ordinary language text", initial: null, keys: ["a", "Home", "ArrowUp"] },
  { name: "Tab away from the add option", initial: null, keys: ["End", "Tab"] },
];

for (const item of navigation) {
  test("keyboard navigation never opens Add a language: " + item.name, async ({ page }) => {
    const control = combo(page);
    if (item.initial === "last") {
      await control.click();
      const options = list(page).getByRole("option");
      const lastName = (await options.nth((await options.count()) - 2).innerText()).trim();
      await options.filter({ hasText: lastName }).last().click();
    } else if (item.initial) {
      await mouseChoose(page, item.initial);
    }
    await expect(list(page)).toBeHidden();
    const before = item.initial === "last" ? "he" : item.initial ? "fi" : "en";
    await expect(page.locator("html")).toHaveAttribute("lang", before);

    // Reach the language control through the normal Tab order.
    await control.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(control).toBeFocused();

    for (const key of item.keys) {
      await page.keyboard.press(key);
      await expect(dialog(page)).toHaveCount(0);
      await expect(page.locator("html")).toHaveAttribute("lang", before);
    }
    if (item.name === "Space, End, Escape") {
      await expect(control).toHaveAttribute("aria-expanded", "false");
      await expect(control).toBeFocused();
    }
  });
}

for (const key of ["Enter", "Space"]) {
  test(key + " on Add another language opens a labelled dialog and returns focus", async ({ page }) => {
    const control = combo(page);
    await expect(control).toHaveAttribute("aria-haspopup", "listbox");
    await expect(control).toHaveAttribute("aria-expanded", "false");
    await control.focus();
    await page.keyboard.press("End");
    const add = list(page).getByRole("option", { name: "+ Add another language…" });
    await expect(add).toBeVisible();
    await expect(control).toHaveAttribute("aria-activedescendant", await add.getAttribute("id"));
    await expect(dialog(page)).toHaveCount(0);
    await page.keyboard.press(key);

    const named = page.getByRole("dialog", { name: "Add a language" });
    await expect(named).toBeVisible();
    const heading = named.getByRole("heading", { name: "Add a language" });
    await expect(named).toHaveAttribute("aria-labelledby", await heading.getAttribute("id"));
    const input = named.getByRole("textbox");
    await expect(input).toBeFocused();

    await page.keyboard.press("Shift+Tab");
    await expect(named.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(input).toBeFocused();
    await input.fill("Klingon");
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press("Tab");
      await expect.poll(() => named.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    }

    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await expect(control).toBeFocused();
    await expect(control).toHaveAccessibleName("Language — English");
  });
}

test("mouse selection opens the dialog and it stays open after release", async ({ page }) => {
  const control = combo(page);
  await control.click();
  const add = list(page).getByRole("option", { name: "+ Add another language…" });
  await add.scrollIntoViewIfNeeded();
  const box = await add.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.up();

  const named = page.getByRole("dialog", { name: "Add a language" });
  await expect(named).toBeVisible();
  await expect(named.getByRole("textbox")).toBeFocused();
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(named).toBeVisible();

  await named.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(control).toBeFocused();
});

test("overlay press and release closes the dialog, but dragging does not", async ({ page }) => {
  const control = combo(page);
  await mouseChoose(page, "+ Add another language…");
  const named = page.getByRole("dialog", { name: "Add a language" });
  await expect(named).toBeVisible();
  const heading = named.getByRole("heading", { name: "Add a language" });
  const inside = await heading.boundingBox();
  const x = inside.x + 5;
  const y = inside.y + inside.height / 2;

  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(5, 5, { steps: 8 });
  await page.mouse.up();
  await expect(named).toBeVisible();

  await page.mouse.move(5, 5);
  await page.mouse.down();
  await page.mouse.move(x, y, { steps: 8 });
  await page.mouse.up();
  await expect(named).toBeVisible();

  await page.mouse.move(5, 5);
  await page.mouse.down();
  await page.mouse.up();
  await expect(dialog(page)).toHaveCount(0);
  await expect(control).toBeFocused();
});

for (const method of ["Enter", "Space", "mouse"]) {
  test("switching to Finnish and Hebrew works with " + method, async ({ page }) => {
    const choose = method === "mouse"
      ? (name) => mouseChoose(page, name)
      : (name) => keyboardChoose(page, name, method);

    await choose(/^Suomi/);
    await expect(page.locator("html")).toHaveAttribute("lang", "fi");
    await expect(page.locator("html")).toHaveAttribute("dir", "ltr");
    await expect(combo(page)).toContainText("Suomi");
    await expect(combo(page)).toBeFocused();

    await choose(/^עברית/);
    await expect(page.locator("html")).toHaveAttribute("lang", "he");
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await expect(combo(page)).toContainText("עברית");
    await expect(dialog(page)).toHaveCount(0);

    await combo(page).click();
    await expect(list(page)).toBeVisible();
    await expect(list(page)).toBeInViewport();
    await expect(list(page).getByRole("option", { name: /^עברית/, selected: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(list(page)).toBeHidden();
    await expect(combo(page)).toBeFocused();
  });
}

test("the phone header supports touch selection", async ({ browser }) => {
  const context = await browser.newContext({
    baseURL: process.env.AOE_TEST_BASE_URL || "http://127.0.0.1:3298",
    viewport: { width: 360, height: 800 },
    isMobile: true,
    hasTouch: true,
    locale: "en-US",
  });
  try {
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      return ["127.0.0.1", "localhost"].includes(url.hostname) || ["data:", "blob:"].includes(url.protocol)
        ? route.continue() : route.abort();
    });
    const page = await context.newPage();
    await page.goto("/experience");
    const control = combo(page);
    await control.tap();
    await expect(list(page)).toBeInViewport();
    await list(page).getByRole("option", { name: "+ Add another language…" }).tap();
    await expect(page.getByRole("dialog", { name: "Add a language" })).toBeVisible();
    await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).tap();
    await expect(dialog(page)).toHaveCount(0);
    await expect(control).toBeFocused();
  } finally {
    await context.close();
  }
});

test("type-ahead moves without changing language, and Enter confirms it", async ({ page }) => {
  const control = combo(page);
  await control.focus();
  await page.keyboard.type("Suo");
  const finnish = list(page).getByRole("option", { name: /^Suomi/ });
  await expect(finnish).toBeVisible();
  await expect(control).toHaveAttribute("aria-activedescendant", await finnish.getAttribute("id"));
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await page.keyboard.press("Enter");
  await expect(page.locator("html")).toHaveAttribute("lang", "fi");
  await expect(dialog(page)).toHaveCount(0);
});

test("another modal, Sign in to continue, keeps its overlay behavior", async ({ page }) => {
  const openSignIn = async () => {
    const trigger = page.getByRole("button", { name: "Sign in", exact: true });
    if (!(await trigger.isVisible())) await page.getByRole("button", { name: "Ask the hub AI" }).click();
    await trigger.click();
    const signIn = dialog(page);
    await expect(signIn.getByRole("heading", { name: "Sign in to continue" })).toBeVisible();
    return signIn;
  };

  const signIn = await openSignIn();
  const box = await signIn.getByRole("heading").boundingBox();
  await page.mouse.move(box.x + 5, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(5, 5, { steps: 5 });
  await page.mouse.up();
  await expect(signIn).toBeVisible();

  await page.mouse.click(5, 5);
  await expect(dialog(page)).toHaveCount(0);

  await openSignIn();
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
});
