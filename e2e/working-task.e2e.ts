import { expect, test, type Page } from "@playwright/test";

async function signIn(page: Page, name: string, path = "/login") {
  await page.goto(path);
  await page.getByRole("link", { name: "Choose a local account" }).click();
  const other = page.locator("details", { hasText: "Use another account" });
  if (await other.getAttribute("open") === null) await other.locator("summary").click();
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Email").fill(`task-${name.split(" ")[0]}-${Date.now()}@example.com`);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
}

async function addTask(page: Page, title: string, owner: string) {
  await page.locator("#tasks summary", { hasText: "Add a task" }).click();
  await page.locator("#t-title").fill(title);
  await page.locator("#t-owner").selectOption({ label: owner });
  await page.getByRole("button", { name: "Add task", exact: true }).click();
  const row = page.locator(".task", { hasText: title });
  await expect(row).toBeVisible();
  return (await row.getAttribute("id"))!.slice("task-".length);
}

const research = {
  summary: "The survey included 42 visiting students.",
  details_md: "The registrar confirmed only 118 participants live on campus.",
  next_step: "Ben, update the chart to show residents only.",
};

// Post through Ana's local connector without calling an AI app.
async function postResearch(ana: Page, projectId: string): Promise<string> {
  await ana.goto("/connect");
  await ana.getByRole("button", { name: "Get my connect prompt" }).click();
  const prompt = await ana.locator(".connect-prompt .copybox pre").textContent();
  const key = prompt!.match(/My personal Huddle key: (\S+)/)![1];
  const response = await ana.request.post("/mcp", {
    headers: { authorization: `Bearer ${key}`, accept: "application/json, text/event-stream" },
    data: {
      jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "post_contribution", arguments: { project_id: projectId, based_on_version: 1, ...research } },
    },
  });
  expect(response.ok()).toBe(true);
  const { result } = await response.json();
  expect(result.isError ?? false).toBe(false);
  return JSON.parse(result.content[0].text).contribution_id;
}

test("a task owner can use a teammate's research, copy a prompt with IDs only and share their work", async ({ page: ana, browser }) => {
  const name = "Campus housing survey";
  const title = "Prepare the residents chart";
  const draft = "The revised chart counts 118 campus residents.";
  await signIn(ana, "Ana Lee");
  await ana.getByLabel("Name your first project").fill(name);
  await ana.getByRole("button", { name: "Create project" }).click();
  await expect(ana).toHaveURL(/\/p\/[0-9a-f-]{36}$/);
  const { origin, pathname: project } = new URL(ana.url());
  const projectId = project.split("/").at(-1)!;
  const unassignedId = await addTask(ana, "Review the appendix", "Unassigned");
  await ana.getByRole("button", { name: "Invite a teammate" }).click();
  const invite = (await ana.locator(".copybox.link pre").innerText()).trim();

  const ben = await browser.newPage({ viewport: { width: 360, height: 800 } });
  try {
    await ben.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
    await signIn(ben, "Ben Ortiz", new URL(invite).pathname);
    await ben.getByRole("button", { name: "Join project" }).click();
    await expect(ben).toHaveURL(project);
    const taskId = await addTask(ben, title, "Ben Ortiz");
    await expect(ben.locator(`#task-${taskId} select[name="state"]`)).toHaveValue("accepted");
    const task = `${project}/tasks/${taskId}`;
    // Only the assignee can open this page, even when the visitor owns the project.
    await ana.goto(task);
    await expect(ana.getByRole("heading", { name: "404" })).toBeVisible();
    await ben.goto(`${project}/tasks/${unassignedId}`);
    await expect(ben.getByRole("heading", { name: "404" })).toBeVisible();

    const sourceId = await postResearch(ana, projectId);
    const sourceUrl = `${task}?source=${sourceId}`;
    await ben.goto(project);
    const forYou = ben.locator(".for-you");
    await expect(forYou).toContainText(research.next_step);
    await expect(forYou.getByRole("link", { name: "Use for my task" })).toHaveAttribute("href", sourceUrl);
    await forYou.getByRole("link", { name: title }).click();
    await expect(ben).toHaveURL(task);
    await expect(ben.getByText(research.summary, { exact: true })).toBeVisible();

    const summary = ben.locator('textarea[name="summary"]');
    await summary.fill(draft);
    await ben.getByRole("link", { name: "Use this post" }).click();
    await expect(ben).toHaveURL(sourceUrl);
    await expect(summary).toHaveValue(draft);
    await expect(ben.getByText(research.details_md, { exact: true })).toBeVisible();
    const copy = ben.getByRole("button", { name: "Copy task prompt" });
    const show = ben.locator("summary", { hasText: "Show prompt" });
    await show.click();
    const preview = ben.locator(".task-prompt pre");
    await expect(preview).toBeVisible();
    const prompt = (await preview.textContent())!;
    expect(/hk_|@example\.com|\b(Ana|Lee|Ben|Ortiz)\b/i.test(prompt)).toBe(false);
    for (const id of [projectId, taskId, sourceId]) expect(prompt).toContain(id);
    for (const text of [name, title, ...Object.values(research)]) expect(prompt).not.toContain(text);
    expect(await ben.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
    await copy.click();
    await expect.poll(() => ben.evaluate(async text => await navigator.clipboard.readText() === text, prompt)).toBe(true);

    for (const [button, lang] of [["中文", "zh-CN"], ["English", "en"]]) {
      await ben.getByRole("button", { name: button, exact: true }).click();
      await expect(ben.locator("html")).toHaveAttribute("lang", lang);
      await expect(summary).toHaveValue(draft);
      expect(await ben.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
    }
    const share = ben.getByRole("button", { name: "Share with team" });
    await share.click();
    await expect(ben).toHaveURL(url => url.pathname === project);
    const post = ben.locator("article.entry", { hasText: draft });
    await expect(post.locator(".by strong")).toHaveText("Ben Ortiz");
    await expect(post.locator(".by")).toContainText(title);
    await ben.locator(`#c-${sourceId}`).getByRole("link", { name: "Use for my task" }).click();
    await expect(ben).toHaveURL(sourceUrl);
    await expect(ben.getByRole("heading", { name: "Latest on this task" })).toBeVisible();
    await expect(ben.getByText(draft, { exact: true })).toBeVisible();

    await ana.goto(project);
    await expect(ana.locator("article.entry", { hasText: draft }).locator(".by strong")).toHaveText("Ben Ortiz");
    await ana.getByRole("link", { name: "View source post" }).click();
    await expect(ana).toHaveURL(`${project}/posts/${sourceId}`);
    await expect(ana.getByText(research.details_md, { exact: true })).toBeVisible();
    await ana.goto(project);
    const access = ana.locator("#agent-access");
    await access.getByRole("button", { name: "Pause agents" }).click();
    await expect(access.getByRole("status")).toHaveText("Paused");
    await ben.reload();
    await expect(share).toBeVisible();
    await expect(copy).toHaveCount(0);
    await expect(show).toHaveCount(0);
    await expect(preview).toHaveCount(0);
  } finally {
    await ben.close();
  }
});
