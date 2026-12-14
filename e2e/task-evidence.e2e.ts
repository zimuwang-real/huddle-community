import { expect, test, type Page } from "@playwright/test";

async function signIn(page: Page, name: string, path = "/login") {
  await page.goto(path);
  await page.getByRole("link", { name: "Choose a local account" }).click();
  const other = page.locator("details", { hasText: "Use another account" });
  if (await other.getAttribute("open") === null) await other.locator("summary").click();
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Email").fill(`evidence-${name.split(" ")[0]}-${Date.now()}@example.com`);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
}

// Use each fictional teammate's connector directly. No AI app or external service runs.
async function connect(page: Page) {
  await page.goto("/connect");
  await page.getByRole("button", { name: "Get my connect prompt" }).click();
  const prompt = await page.locator(".connect-prompt .copybox pre").textContent();
  const key = prompt!.match(/My personal Huddle key: (\S+)/)![1];
  return async (name: string, args: Record<string, unknown>) => {
    const response = await page.request.post("/mcp", {
      headers: { authorization: `Bearer ${key}`, accept: "application/json, text/event-stream", "content-type": "application/json" },
      data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
    });
    expect(response.ok()).toBe(true);
    const text = await response.text();
    const line = text.split("\n").find((l) => l.startsWith("data:"));
    const { result } = JSON.parse(line ? line.slice(5) : text);
    expect(result.isError ?? false, name).toBe(false);
    return JSON.parse(result.content[0].text);
  };
}

test("a source correction reaches the chart owner, whose agent can advise and whose review closes it", async ({ page: ana, browser }) => {
  const title = "Slide 3 chart";
  const note = "Check whether the Friday spike changes our regular weekday comparison.";
  const source = "Campus transit service bulletin";
  const detail = "Game tickets included free rides on Friday.";
  const answer = "Compare Monday through Thursday and label Friday as special service.";

  await signIn(ana, "Ana Lee");
  await ana.getByLabel("Name your first project").fill("Campus bus routes");
  await ana.getByRole("button", { name: "Create project" }).click();
  await expect(ana).toHaveURL(/\/p\/[0-9a-f-]{36}$/);
  const project = ana.url();
  const projectId = new URL(project).pathname.split("/").pop()!;
  await ana.getByRole("button", { name: "Invite a teammate" }).click();
  const invite = (await ana.locator(".copybox.link pre").innerText()).trim();

  const ben = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await signIn(ben, "Ben Ortiz", new URL(invite).pathname);
    await ben.getByRole("button", { name: "Join project" }).click();
    await expect(ben).toHaveURL(project);
    await ben.locator("#tasks summary", { hasText: "Add a task" }).click();
    await ben.locator("#t-title").fill(title);
    await ben.locator("#t-owner").selectOption({ label: "Ben Ortiz" });
    await ben.getByRole("button", { name: "Add task", exact: true }).click();
    const row = ben.locator(".task", { hasText: title });
    await expect(row).toBeVisible();
    const taskId = (await row.getAttribute("id"))!.slice("task-".length);
    const benAgent = await connect(ben);

    const anaAgent = await connect(ana);
    const post = await anaAgent("post_contribution", {
      project_id: projectId, based_on_version: 1, summary: "The Dorm route ran extra buses for Friday’s game.",
      details_md: detail, evidence: [{ title: source, note: "Special service ran on Friday only." }],
    });
    await ana.goto(project);
    const article = ana.locator(`article#c-${post.contribution_id}`);
    await article.locator("summary", { hasText: "Flag for a task" }).click();
    const tasks = article.locator('select[name="task_id"]');
    await expect(tasks.locator(`option[value="${taskId}"]`)).toContainText(title);
    await tasks.selectOption(taskId);
    await article.locator('textarea[name="note"]').fill(note);
    await article.getByRole("button", { name: "Flag task", exact: true }).click();
    await expect(ana).toHaveURL(/\/checks\/[0-9a-f-]{36}/);
    const noteId = new URL(ana.url()).pathname.split("/").pop()!;
    const checkUrl = `${project}/checks/${noteId}`;
    await expect(ana).toHaveURL(checkUrl);
    await expect(ana.getByRole("heading", { name: "Review evidence" })).toBeVisible();
    await expect(ana.locator("main")).toContainText(note);
    await expect(ana.locator("main")).toContainText(detail);
    await expect(ana.getByRole("button", { name: "Ask my agent to check" })).toHaveCount(0);

    await ben.goto(project);
    const review = ben.locator(".for-you").getByRole("link", { name: "Review evidence" });
    await review.click();
    await expect(ben).toHaveURL(checkUrl);
    const main = ben.locator("main");
    await expect(main).toContainText(title);
    await expect(main).toContainText(source);
    await expect(main).toContainText(note);
    await ben.getByRole("button", { name: "Ask my agent to check" }).click();
    await expect(main).toContainText("Waiting for your agent");
    await expect(ben.getByRole("button", { name: "Cancel request" })).toBeVisible();

    const { task_checks } = await benAgent("whats_new", { project_id: projectId });
    expect(task_checks).toMatchObject([{
      check_id: expect.any(String), note_id: noteId, task_id: taskId,
      source_contribution_id: post.contribution_id,
    }]);
    // A correction between reading and answering must be visible next to the advice.
    await anaAgent("post_contribution", {
      project_id: projectId, based_on_version: 1, replaces_contribution_id: post.contribution_id,
      summary: "The extra buses ran on Friday evening only.",
    });
    await benAgent("answer_task_check", { check_id: task_checks[0].check_id, result: answer });
    await ben.reload();
    await expect(main).toContainText(answer);
    await expect(main).toContainText("The extra buses ran on Friday evening only.");
    await expect(main).toContainText("Confirm the reply uses the latest version");
    await main.getByText("Original finding", { exact: true }).click();
    await expect(main.getByText(detail)).toBeVisible();
    await expect(main).not.toContainText("Waiting for your agent");
    expect(await ben.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await ben.getByRole("button", { name: "Mark reviewed" }).click();
    await expect(ben.getByRole("button", { name: "Reopen" })).toBeVisible();
    await ben.goto(project);
    await expect(row).toBeVisible();
    await expect(review).toHaveCount(0);
  } finally {
    await ben.close();
  }
});

test("a person can share a finding, cancel an unstarted check and review without connecting an agent", async ({ page }) => {
  await signIn(page, "Kim Allen");
  await page.getByLabel("Name your first project").fill("Seminar report");
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page).toHaveURL(/\/p\/[0-9a-f-]{36}$/);
  const share = page.locator(".share-finding");
  await share.locator("summary").click();
  await expect(share.locator("select")).toHaveCount(0);
  await page.locator("#finding").fill("The study counted one holiday.");
  await page.locator("#source-title").fill("Field notes");
  await page.getByLabel("Source link").fill("https://example.org/notes");
  await share.getByRole("button", { name: "Share finding" }).click();
  await expect(page).toHaveURL(/#c-/);
  await page.locator("#tasks summary", { hasText: "Add a task" }).click();
  await page.locator("#t-title").fill("Summary");
  await page.locator("#t-owner").selectOption({ label: "Kim Allen" });
  await page.getByRole("button", { name: "Add task", exact: true }).click();
  await expect(page.locator(".task", { hasText: "Summary" })).toBeVisible();
  const flag = page.locator("article.entry .flag-task");
  await flag.locator("summary").click();
  await flag.locator("select").selectOption({ index: 1 });
  await flag.locator("textarea").fill("Does this change the average?");
  await flag.getByRole("button", { name: "Flag task" }).click();
  await expect(page.getByRole("link", { name: "Field notes" })).toHaveAttribute("href", "https://example.org/notes");
  await page.getByRole("button", { name: "Ask my agent to check" }).click();
  await expect(page.getByText(/No agent has checked in yet/)).toBeVisible();
  await page.getByRole("button", { name: "Cancel request" }).click();
  await expect(page.getByText("Waiting for your agent")).toHaveCount(0);
  await page.getByRole("button", { name: "Mark reviewed" }).click();
  await page.getByRole("button", { name: "Reopen" }).click();
  await expect(page.getByRole("button", { name: "Mark reviewed" })).toBeVisible();
  await page.getByRole("link", { name: "Back to project" }).click();
  await expect(page.locator(".for-you .evidence-alert")).toHaveCount(1);
});
