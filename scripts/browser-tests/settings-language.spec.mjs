import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const { test, expect } = require(path.resolve(process.env.PLAYWRIGHT_MODULE || fileURLToPath(new URL("../../node_modules/playwright", import.meta.url))) + "/test");

// This test uses only a local mock authentication server.
test("signed-in header and settings use the language menu, and another settings dialog still works", async ({ page, context, request, baseURL }) => {
  const auth = process.env.AOE_TEST_MOCK_AUTH_URL;
  test.skip(!auth, "Set AOE_TEST_MOCK_AUTH_URL to run with a local mock member");
  expect(["127.0.0.1", "localhost"]).toContain(new URL(auth).hostname);

  const response = await request.post(auth + "/auth/v1/token?grant_type=password", {
    data: { email: "member@example.test", password: "local-test" },
  });
  expect(response.ok()).toBeTruthy();
  const session = await response.json();
  await context.addCookies([{
    name: "sb-127-auth-token",
    value: "base64-" + Buffer.from(JSON.stringify(session)).toString("base64url"),
    url: baseURL,
  }]);
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    return ["127.0.0.1", "localhost"].includes(url.hostname) || ["data:", "blob:"].includes(url.protocol)
      ? route.continue() : route.abort();
  });

  await page.goto("/settings");
  const header = page.getByRole("banner").getByRole("combobox").filter({ visible: true });
  const main = page.getByRole("main").getByRole("combobox", { name: /^Language|Language —|עברית/ });
  await expect(main).toBeVisible();

  for (const control of [header, main]) {
    await control.click();
    await page.getByRole("listbox").getByRole("option", { name: /^עברית/ }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", "he");
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await expect(control).toBeFocused();

    await control.click();
    await page.getByRole("listbox").getByRole("option", { name: /^English/ }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");

    await control.click();
    await page.getByRole("listbox").getByRole("option", { name: "+ Add another language…" }).click();
    await expect(page.getByRole("dialog", { name: "Add a language" }).getByRole("textbox")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(control).toBeFocused();
  }

  const trigger = page.getByRole("button", { name: "Delete my account" });
  await trigger.click();
  const other = page.getByRole("dialog");
  await expect(other.getByRole("heading", { name: "Delete your account?" })).toBeVisible();
  await other.getByRole("textbox").fill("test");
  await expect(other.getByRole("textbox")).toHaveValue("test");
  await expect(other.getByRole("textbox")).toBeFocused();
  await page.mouse.click(5, 5);
  await expect(other).toHaveCount(0);
  await expect(trigger).toBeFocused();
});
