import { expect, test, type Page } from "@playwright/test";

async function footer(page: Page) {
  const footer = page.locator("footer.site-footer");
  await expect(footer).toContainText("Huddle v0.1");
  const link = footer.getByRole("link", { name: "Give feedback" });
  await expect(link).toHaveAttribute("href", /^https:\/\/docs\.google\.com\/forms\/d\/e\/[A-Za-z0-9_-]+\/viewform\?usp=header$/);
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("referrerpolicy", "no-referrer");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
}

test("a visitor can check a poster, make their own change, review it and give feedback before signing in", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/");
  await footer(page);
  await expect(page.locator("body")).not.toContainText(/\b(?:test|testing|beta|preview|trial)\b/i);
  const sample = page.getByRole("region", { name: "Your poster" });
  const draft = sample.getByRole("group", { name: "Your poster draft" });
  await expect(draft).toContainText("THE QUAD");
  await expect(sample).toContainText("No AI runs in this example.");
  await sample.getByRole("button", { name: "Ask my agent to check" }).click();
  await expect(sample).toContainText("Based on Ana’s update in Huddle, replace The Quad with Main Hall. Keep Friday at 8 PM.");
  await expect(draft).toContainText("THE QUAD");
  await sample.getByRole("button", { name: "I updated my poster file" }).click();
  const updated = sample.getByRole("group", { name: "Your updated poster" });
  await expect(updated).toContainText("MAIN HALL");
  await expect(updated).toContainText("FRI 8 PM");
  await sample.getByRole("button", { name: "Mark reviewed" }).click();
  await expect(sample).toContainText("Reviewed by Ben");
  await expect(updated).toContainText("MAIN HALL");
  await sample.getByRole("button", { name: "Start over" }).click();
  await expect(draft).toContainText("THE QUAD");
  await expect(sample.getByRole("button", { name: "Ask my agent to check" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  await page.goto("/login?error=1&next=/join/example-private-token");
  await footer(page);
  await expect(page.locator("footer a")).not.toHaveAttribute("href", /private-token/);
});

test("Google sign-in can start from home without an invitation or a second sign-in page", async ({ page }) => {
  await page.goto("/");
  await page.getByText("Choose a local account").click();
  await expect(page).toHaveURL(/\/fake-google\/sign-in/);
  await expect(page.getByRole("main")).not.toContainText(/\b(?:test mode|beta|preview|trial)\b/i);
  const other = page.locator("details", { hasText: "Use another account" });
  if (await other.getAttribute("open") === null) await other.locator("summary").click();
  await page.getByLabel("Name").fill("Robin Reed");
  await page.getByLabel("Email").fill(`robin-${Date.now()}@example.com`);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByLabel("Name your first project")).toBeVisible();
  await footer(page);
});

test("a cancelled Google sign-in keeps the intended team on retry", async ({ page }) => {
  await page.goto("/auth/callback?error=access_denied&next=%2Fjoin%2Fclass-project");
  await expect(page.getByText(/Sign-in didn/)).toBeVisible();
  await expect(page.getByText("Choose a local account")).toHaveAttribute("href", "/fake-google/sign-in?next=%2Fjoin%2Fclass-project");
  await footer(page);
});

test("project polling respects a busy server, recovers, then stops after sign-out", async ({ page }) => {
  await page.clock.install();
  await page.goto("/");
  await page.getByText("Choose a local account").click();
  const other = page.locator("details", { hasText: "Use another account" });
  if (await other.getAttribute("open") === null) await other.locator("summary").click();
  await page.getByLabel("Name").fill("Taylor");
  await page.getByLabel("Email").fill(`live-${Date.now()}@example.com`);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByLabel("Name your first project").fill("Active project");
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.locator("#plan")).toBeVisible();

  let calls = 0;
  await page.route("**/activity", async route => {
    calls++;
    if (calls === 1) await route.fulfill({ status: 429, body: "Busy", headers: { "retry-after": "90" } });
    else if (calls === 2) await route.continue();
    else await route.fulfill({ status: 401, body: "Signed out" });
  });
  const tick = async (ms: number, expected: number) => {
    const reply = page.waitForResponse(r => r.url().endsWith("/activity") && r.status() === expected);
    await page.clock.fastForward(ms);
    const response = await reply;
    if (expected === 200) await response.json();
    // Flush the browser's fetch completion before the next jump in virtual time.
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  };
  await tick(16_000, 429);
  await page.clock.fastForward(60_000);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  expect(calls).toBe(1);
  await tick(31_000, 200);
  await tick(16_000, 401);
  await expect(page.getByText(/Live updates stopped/)).toBeVisible();
  await page.clock.fastForward(300_000);
  expect(calls).toBe(3);
});
