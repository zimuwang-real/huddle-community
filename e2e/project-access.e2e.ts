import { expect, test, type Page } from "@playwright/test";

async function signIn(page: Page, name: string, path = "/login") {
  await page.goto(path);
  await page.getByRole("link", { name: "Choose a local account" }).click();
  const other = page.locator("details", { hasText: "Use another account" });
  if (await other.getAttribute("open") === null) await other.locator("summary").click();
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Email").fill(name.toLowerCase() + "-" + Date.now() + "@example.com");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
}

test("teammates can limit all agents, only the owner can restore access, and personal limits still apply", async ({ page, browser }) => {
  await signIn(page, "Sasha");
  await page.getByLabel("Name your first project").fill("Field study");
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page).toHaveURL(/\/p\/[0-9a-f-]{36}$/);
  const project = page.url();
  const access = page.locator("#agent-access");
  await expect(access.getByRole("status")).toHaveText("Active");
  await page.getByRole("button", { name: "Invite a teammate" }).click();
  const invite = (await page.locator(".copybox.link pre").innerText()).trim();
  const member = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await signIn(member, "Robin", new URL(invite).pathname);
    await member.getByRole("button", { name: "Join project" }).click();
    await expect(member).toHaveURL(project);
    const controls = member.locator("#agent-access");
    await member.getByRole("link", { name: "Agent access", exact: true }).click();
    await expect(controls).toBeInViewport();
    await controls.getByText("What this controls").click();
    await expect(controls.getByText(/signed links/)).toBeVisible();

    // Keep the owner's draft open while a teammate changes access.
    await page.getByText("Add requirements or context").click();
    await page.locator("#c-title").fill("Course policy");
    await page.locator("#c-content").fill("Review the assignment together.");
    await controls.getByRole("button", { name: "Set read-only" }).click();
    await expect(controls.getByRole("status")).toHaveText("Read-only");
    await expect(controls.getByRole("button", { name: "Allow reading and editing" })).toHaveCount(0);
    await expect(member.locator("#context")).toContainText("Ask Sasha");
    await page.getByRole("button", { name: "Save and ask agents to plan" }).click();
    await expect(page.locator(".notice")).toContainText("Brief saved.");
    await expect(page.getByRole("link", { name: "Course policy" })).toBeVisible();
    await expect(page.locator("#agent-plan")).toHaveCount(0);

    await controls.getByRole("button", { name: "Pause agents" }).click();
    await expect(controls.getByRole("status")).toHaveText("Paused");
    await expect(controls.getByRole("button")).toHaveCount(0);
    await expect(member.locator('button[value="ask"]')).toHaveCount(0);
    await expect(member.locator("#connect summary")).toHaveCount(0);
    await expect(member.locator("#preferences summary")).toBeVisible();
    expect(await member.evaluate(() => document.documentElement.scrollWidth)).toBe(390);

    await member.getByRole("link", { name: "Personal setting · Active" }).click();
    await member.getByRole("radio", { name: /Paused/ }).check();
    await member.getByRole("button", { name: "Save", exact: true }).click();
    await expect(member.getByText("Saved.", { exact: true })).toBeVisible();

    await page.goto(project);
    await expect(access.getByRole("status")).toHaveText("Paused");
    await access.getByRole("button", { name: "Allow reading and editing" }).click();
    await expect(access.getByRole("status")).toHaveText("Active");
    await expect(page.locator("#agent-plan").getByRole("button", { name: "Ask agents" })).toBeVisible();
    await expect(page.locator(".member", { hasText: "Robin" }).locator(".agent-line")).toContainText("Paused");
    await member.goto(project);
    await expect(controls.getByRole("status")).toHaveText("Active");
    await expect(member.locator("#context")).toContainText("Your agent is paused across all projects");
    await expect(member.getByRole("link", { name: "Set it to Active" }).first()).toHaveAttribute("href", "/agents/me#settings");
    await expect(member.locator("#agent-plan")).toHaveCount(0);
    await expect(member.locator('#context button[value="skip"]')).toHaveCount(1);
  } finally {
    await member.close();
  }
});
