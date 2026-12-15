import { test, expect, type Page } from "@playwright/test";

test.use({ locale: "zh-CN", viewport: { width: 360, height: 780 } });

async function change(page: Page, label: "中文" | "English") {
  const url = page.url();
  await page.getByRole("button", { name: label, exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", label === "中文" ? "zh-CN" : "en");
  await expect(page).toHaveURL(url);
}

test("English is the default even for a Chinese browser and each visitor controls their language", async ({ page, browser }) => {
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await page.getByRole("button", { name: "Ask my agent to check" }).click();
  await page.getByRole("button", { name: "Tasks", exact: true }).click();
  await change(page, "中文");
  await expect(page.getByRole("button", { name: "任务", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "你的海报" }).click();
  await expect(page.getByRole("group", { name: "你的海报初稿" })).toContainText("校园广场");
  await expect(page.locator(".example-answer")).toContainText("把“校园广场”改成“大礼堂”");
  await expect(page.getByRole("link", { name: "提交反馈" })).toHaveAttribute("href", /^https:\/\/docs.google.com\/forms\//);
  for (const width of [360, 320]) {
    await page.setViewportSize({ width, height: 780 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
  await page.getByRole("button", { name: "我已修改海报文件" }).click();
  await change(page, "English");
  await expect(page.getByRole("group", { name: "Your updated poster" })).toContainText("MAIN HALL");
  await change(page, "中文");
  await page.getByRole("button", { name: "标为已核对" }).click();
  await expect(page.getByText("Ben（你）已核对")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "校园开放麦之夜" })).toBeVisible();
  const other = await browser.newPage({ locale: "zh-CN" });
  try {
    await other.goto("/");
    await expect(other.locator("html")).toHaveAttribute("lang", "en");
  } finally {
    await other.close();
  }
  await page.goto("/login?next=%2Fjoin%2Fclass-team&error=1");
  await expect(page.getByText("登录未完成，请重试。")).toBeVisible();
  await expect(page.getByText("选择本地账号")).toHaveAttribute("href", "/fake-google/sign-in?next=%2Fjoin%2Fclass-team");
  await change(page, "English");
  await page.reload();
  await expect(page.getByText("Sign in to Huddle")).toBeVisible();
});

test("language changes preserve an unfinished title, plan, and change summary", async ({ page }) => {
  await page.goto("/");
  await change(page, "中文");
  await page.getByText("选择本地账号").click();
  const picker = page.locator("details", { hasText: "使用其他账号" });
  if (await picker.getAttribute("open") === null) await picker.locator("summary").click();
  await page.getByLabel("姓名").fill("Lin");
  await page.getByLabel("邮箱").fill(`lin-${Date.now()}@example.com`);
  await page.getByRole("button", { name: "继续", exact: true }).click();
  const name = "Campus transit · 交通";
  await page.getByLabel("给第一个项目起个名字").fill(name);
  await change(page, "English");
  await expect(page.getByLabel("Name your first project")).toHaveValue(name);
  await change(page, "中文");
  await page.getByRole("button", { name: "创建项目" }).click();
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await expect(page.locator("#plan")).toContainText("项目目标");
  await page.locator("#plan").getByText("项目目标", { exact: true }).click();
  const edit = page.locator("#plan .ProseMirror");
  await expect(edit).toBeFocused();
  await page.keyboard.insertText("Keep this draft");
  await page.getByLabel("用一句话说明改动").fill("保留摘要");
  await change(page, "English");
  await expect(edit).toContainText("Keep this draft");
  await expect(page.getByLabel("What changed, in one line")).toHaveValue("保留摘要");
  await expect(page.getByRole("button", { name: "Save new version" })).toBeEnabled();
  await page.getByRole("button", { name: "Save new version" }).click();
  await expect(edit).toHaveCount(0);
  await change(page, "中文");
  await expect(page.locator("#plan")).toContainText("Keep this draft");
  await expect(page.locator("#plan")).toContainText("项目目标");
  for (const width of [320, 360, 540, 768, 1280]) {
    await page.setViewportSize({ width, height: 840 });
    await expect(page.getByRole("button", { name: "English" })).toBeInViewport();
    expect(await page.locator(".sidebar").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
  await page.getByRole("link", { name: "历史版本" }).click();
  await expect(page.getByText("保留摘要").first()).toBeVisible();
  await page.locator(".side-nav").getByText("我的智能体").click();
  await expect(page.locator("main")).toContainText("只读");
  await page.locator(".side-nav").getByText("连接").click();
  await expect(page.locator("main")).toContainText("连接");
});
