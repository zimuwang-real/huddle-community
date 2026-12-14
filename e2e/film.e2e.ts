import { expect, test, type Page } from "@playwright/test";

async function expectEdition(page: Page, lang: "en" | "zh") {
  const player = page.locator("video");
  await expect(player).toBeVisible();
  await expect(player).toHaveAttribute("src", `/film/${lang}.mp4`);
  await expect(player).toHaveAttribute("poster", `/film/${lang}.jpg`);
  await expect(player).toHaveAttribute("preload", "metadata");
  await expect(player).toHaveJSProperty("controls", true);
  await expect(player).toHaveJSProperty("playsInline", true);
  await expect(player).toHaveJSProperty("autoplay", false);
  await expect(page.locator("article")).toHaveAttribute("lang", lang === "zh" ? "zh-CN" : "en");
  await expect(page.getByRole("link", { name: lang === "zh" ? "中文" : "English", exact: true }))
    .toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("link", { name: lang === "zh" ? "打开 Huddle" : "Open Huddle" }))
    .toHaveAttribute("href", "/");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test("the film opens without signing in and changing editions keeps the site language", async ({ page }) => {
  await page.setViewportSize({width: 360, height: 780});
  await page.goto("/");
  await page.getByRole("link", { name: "Watch the film" }).click();
  await expectEdition(page, "en");
  await page.getByText("Read the transcript", { exact: true }).click();
  await expect(page.getByText(/If pickup is after 9:50/)).toBeVisible();
  await page.getByRole("link", { name: "中文", exact: true }).click();
  await expect(page).toHaveURL("/watch?lang=zh");
  await expectEdition(page, "zh");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await page.goto("/watch");
  await expectEdition(page, "en");
});

test("a direct film link can override the saved language for one visit", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "中文", exact: true }).click();
  await page.getByRole("link", { name: "观看短片" }).click();
  await expectEdition(page, "zh");
  await page.getByText("查看影片文字稿", { exact: true }).click();
  await expect(page.getByText(/要等到 9:50 以后才能取餐/)).toBeVisible();
  await page.goto("/watch?lang=en");
  await expectEdition(page, "en");
  await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
  await page.goto("/watch?lang=unknown");
  await expectEdition(page, "zh");
});
