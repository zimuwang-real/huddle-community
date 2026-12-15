import { expect, test, type Page } from "@playwright/test";
import postgres from "postgres";
import { E2E_DB } from "../playwright.config";

async function createFirstProject(page: Page) {
  await page.getByText("Choose a local account").click();
  const other = page.locator("details", { hasText: "Use another account" });
  if (await other.getAttribute("open") === null) await other.locator("summary").click();
  await page.getByLabel("Name").fill("Alex Wu");
  await page.getByLabel("Email").fill(`alex-${Date.now()}@example.com`);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Welcome, Alex" })).toBeVisible();
  await page.getByLabel("Name your first project").fill("Campus transit");
  await page.getByRole("button", { name: "Create project" }).click();
}

test("a first-time visitor can explore the example and start a project directly on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const example = page.getByRole("region", { name: "Example project" });
  await expect(example).toContainText("Ana flagged your poster");
  await example.getByRole("button", { name: "Tasks" }).click();
  await expect(example).toContainText("Design the poster");
  await example.getByRole("button", { name: "Plan" }).click();
  await expect(example).toContainText("Friday at 8 PM");
  await expect(example).toContainText("Ana books the space.");
  await createFirstProject(page);
  await expect(page.locator("#plan")).toBeInViewport();
  await expect(page.getByRole("link", { name: "Invite", exact: true })).toBeInViewport();
  await expect(page.locator(".sidebar .side-section a[aria-current=page]")).toHaveText(/Campus transit/);
  await expect(page.getByRole("link", { name: "My agent", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Invite", exact: true }).click();
  await expect(page.getByRole("button", { name: "Invite a teammate" })).toBeInViewport();
  await expect(page.getByRole("link", { name: "Personal setting · Active" })).toHaveAttribute("href", "/agents/me#settings");
  await page.getByRole("navigation", { name: "Project sections" }).getByText("Brief").click();
  await page.getByText("Add requirements or context").click();
  await page.locator("#c-content").fill("AI may organize data. Write your own analysis.");
  await page.locator("#c-title").fill("Course AI policy");
  await page.getByRole("button", { name: "Save only" }).click();
  await expect(page.locator("#agent-plan")).not.toContainText("Planning request saved");
  await page.getByRole("link", { name: "Course AI policy" }).click();
  await expect(page.getByText("AI may organize data. Write your own analysis.")).toBeVisible();
  await page.getByRole("link", { name: "Back to project" }).click();
  await page.getByRole("navigation", { name: "Project sections" }).getByText("Brief").click();
  await page.getByText("Add requirements or context").click();
  await page.locator("#c-content").fill("Compare two bus routes and prepare one slide.");
  await page.locator("#c-title").fill("Presentation brief");
  await page.getByRole("button", { name: "Save and ask agents to plan" }).click();
  const request = page.locator("#agent-plan");
  await expect(request).toContainText("Planning request saved");
  await expect(request).toContainText("Huddle didn’t start a session");
  await expect(request.getByRole("button")).toHaveCount(0);
  await expect(request).toContainText("No agent with editing access has checked in");
  await expect(request.getByRole("link", { name: "Connect an agent" })).toHaveAttribute("href", "/connect");
  await expect(request.locator(".pulse")).toHaveCount(0);
  await page.locator(".project-nav").getByText("Plan").click();
  await expect(page.locator("#plan")).toBeInViewport();
  await page.locator("#plan").getByText("What the team is making and why.").click();
  await expect(page.locator("#plan .ProseMirror")).toBeFocused();
  await expect(page.getByRole("button", { name: "Save new version" })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("link", { name: "Home", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Welcome back, Alex" })).toBeVisible();
});

test("a Claude acknowledgement never implies ongoing work and a retry requires a click after two minutes", async ({ page }) => {
  await page.clock.install();
  await page.goto("/login");
  await createFirstProject(page);
  await page.getByText("Add requirements or context").click();
  await page.locator("#c-content").fill("Review ridership data.");
  await page.locator("#c-title").fill("Brief");
  await page.getByRole("button", { name: "Save and ask agents to plan" }).click();
  const request = page.locator("#agent-plan");
  await expect(request).toContainText("Planning request saved");
  const id = new URL(page.url()).pathname.split("/").pop()!;

  // Simulate the provider's response locally. No matching Vault entry means
  // even the explicit retry below cannot find a token or send a network request.
  expect(["localhost", "127.0.0.1", "::1"]).toContain(new URL(E2E_DB).hostname);
  const db = postgres(E2E_DB, { max: 1 });
  try {
    await db`insert into run_triggers (user_id, fire_url, token_secret_id)
      select user_id, 'https://api.anthropic.com/test-only', gen_random_uuid()
      from project_members where project_id = ${id} and role = 'owner'`;
    await db`update wake_requests set fire_status = 'started' where project_id = ${id}`;
    await page.reload();
    await expect(request).toContainText("Claude accepted the planning request");
    await expect(request).toContainText("Huddle can’t tell whether the session is running");
    await expect(request.locator(".pulse")).toHaveCount(0);
    await expect(request).toContainText("uses your Claude credits");
    const retry = request.getByRole("button", { name: "Retry with Claude" });
    await expect(retry).toBeDisabled();
    await page.clock.fastForward(60_000);
    await expect(retry).toBeDisabled();
    await page.clock.fastForward(61_000);
    await expect(retry).toBeEnabled();
    await expect(request).toContainText("Claude accepted the planning request");

    await db`update wake_requests set fire_status = 'failed', error = 'Check your token.',
      created_at = now() - interval '3 minutes' where project_id = ${id}`;
    await page.reload();
    await expect(request).toContainText("Check your token.");
    await expect(request.getByRole("link", { name: "Fix wake-ups" })).toHaveAttribute("href", "/connect#wake-ups");
    await retry.click();
    await expect(request).toContainText("Huddle didn’t start a session");
    await expect(request.getByRole("button")).toBeDisabled();
  } finally {
    await db.end();
  }
});
