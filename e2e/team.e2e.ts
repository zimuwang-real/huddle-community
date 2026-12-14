import { expect, test, type Browser, type Page } from "@playwright/test";

/**
 * A two-person team, end to end, in two separate browsers: Ana and Ben sign in
 * through the fake Google, Ana makes a project and invites Ben, Ana puts a big
 * file in the plan (it goes to the fake Drive and is shared with Ben), and an
 * agent's post appears on Ben's open page without a reload.
 */
const run = Date.now().toString(36);
const ana = { name: "Ana Lee", email: `ana-${run}@example.com` };
const ben = { name: "Ben Ortiz", email: `ben-${run}@example.com` };
/** A date a week from now (YYYY-MM-DD) and how the page shows it ("Tue, Dec 1"): due dates must be from today on. */
const dueDate = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
const dueShown = new Date(`${dueDate}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const shown = (d: Date) => d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
/** A Friday at least a week away, and the Saturday after it. */
const friday = (() => { const d = new Date(Date.now() + 7 * 86_400_000); d.setUTCHours(12, 0, 0, 0); while (d.getUTCDay() !== 5) d.setUTCDate(d.getUTCDate() + 1); return d; })();
const fridayDate = friday.toISOString().slice(0, 10);
const fri = shown(friday);
const sat = shown(new Date(friday.getTime() + 86_400_000));

async function signIn(browser: Browser, who: { name: string; email: string }, path = "/login", timezoneId?: string) {
  const page = await (await browser.newContext(timezoneId ? { timezoneId } : {})).newPage();
  await page.goto(path);
  await page.getByRole("link", { name: "Choose a local account" }).click();
  await chooseAccount(page, who);
  if (path.startsWith("/join/")) await page.getByRole("button", { name: "Join project" }).click();
  return page;
}

async function chooseAccount(page: Page, who: { name: string; email: string }) {
  await expect(page.getByRole("heading", { name: "Choose an account" })).toBeVisible();
  const details = page.locator("details", { hasText: "Use another account" });
  if (!(await details.getAttribute("open") !== null)) await details.locator("summary").click();
  await page.getByLabel("Name").fill(who.name);
  await page.getByLabel("Email").fill(who.email);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
}

async function mcp(page: Page, key: string, name: string, args: Record<string, unknown>) {
  const res = await page.request.post("/mcp", {
    headers: { authorization: `Bearer ${key}`, accept: "application/json, text/event-stream", "content-type": "application/json" },
    data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
  });
  expect(res.ok()).toBe(true);
  const body = await res.text();
  const line = body.split("\n").find((l) => l.startsWith("data:"));
  return JSON.parse(line ? line.slice(5) : body).result;
}

test("an invitation on a shared computer lets you switch accounts before joining", async ({ browser }) => {
  const owner = await signIn(browser, { name: "Kai Jones", email: `kai-${run}@example.com` });
  await owner.getByLabel("Name your first project").fill("Private seminar project");
  await owner.getByRole("button", { name: "Create project" }).click();
  await expect(owner).toHaveURL(/\/p\/[0-9a-f-]{36}$/);
  const project = owner.url();
  await owner.getByRole("button", { name: "Invite a teammate" }).click();
  const invite = (await owner.locator(".copybox.link pre").innerText()).trim();

  const previous = { name: "Alex Kim", email: `alex-shared-${run}@example.com` };
  const intended = { name: "Dana Park", email: `dana-${run}@example.com` };
  const shared = await signIn(browser, previous);
  await expect(shared.getByRole("heading", { name: /Welcome, Alex/ })).toBeVisible();
  await shared.goto(invite);
  await expect(shared.locator("main")).toContainText(previous.email);
  await expect(shared.locator("main")).not.toContainText("Private seminar project");
  await shared.getByRole("link", { name: "Start your own project" }).click();
  await expect(shared.getByLabel("Name your first project")).toBeVisible();
  await shared.goto(invite);
  await shared.getByRole("button", { name: "Use another account" }).click();
  await chooseAccount(shared, intended);
  await expect(shared).toHaveURL(invite);
  await expect(shared.locator("main")).toContainText(intended.email);
  await owner.reload();
  await expect(owner.locator(".member")).toHaveCount(1);

  await shared.getByRole("button", { name: "Join project" }).click();
  await expect(shared).toHaveURL(project);
  await expect(shared.locator(".member")).toHaveCount(2);
  await expect(shared.locator(".member", { hasText: intended.name })).toBeVisible();
  await expect(shared.locator(".member", { hasText: previous.name })).toHaveCount(0);

  await shared.goto("/join/not-a-real-token");
  await shared.getByRole("button", { name: "Join project" }).click();
  await expect(shared.getByRole("heading", { name: "Can't join" })).toBeVisible();
  await expect(shared.locator("main").getByRole("alert")).toContainText("invalid or expired");
});

test("a team of two: sign in, invite, big file to Drive, agent post", async ({ browser }) => {
  // Ana signs in and starts a project.
  const a = await signIn(browser, ana);
  await expect(a.getByRole("heading", { name: /Welcome, Ana/ })).toBeVisible();
  await a.getByPlaceholder("e.g. City Planning 101 report").fill("Smoke test project");
  await a.getByRole("button", { name: "Create" }).click();
  await expect(a).toHaveURL(/\/p\/[0-9a-f-]{36}$/);
  const projectUrl = a.url();
  const projectId = projectUrl.split("/p/")[1];

  // Ana invites Ben; Ben signs in from the invite link and lands in the project.
  await a.getByRole("button", { name: "Invite a teammate" }).click();
  const invite = (await a.locator(".copybox.link pre").textContent())!.trim();
  expect(invite).toMatch(/\/join\//);
  const b = await signIn(browser, ben, new URL(invite).pathname);
  await expect(b).toHaveURL(projectUrl);
  await expect(b.locator(".member", { hasText: "Ana Lee" })).toBeVisible();

  // Ana adds a 3 MB video to the plan: too big for Huddle, so it goes to her (fake) Drive.
  await a.reload();
  await expect(a.locator(".member", { hasText: "Ben Ortiz" })).toBeVisible();
  const edit = a.getByRole("form", { name: "Edit plan" });
  await a.getByRole("button", { name: "Click to edit" }).click();
  await edit.locator('input[type="file"]').setInputFiles({ name: "site-visit.mp4", mimeType: "video/mp4", buffer: Buffer.alloc(3 * 1024 * 1024) });
  await edit.getByRole("button", { name: "Put in my Drive" }).click();
  await expect(edit.locator(".ProseMirror a", { hasText: "site-visit.mp4" })).toBeVisible({ timeout: 15_000 });
  await edit.getByLabel("What changed, in one line").fill("Added the site visit video");
  await edit.getByRole("button", { name: "Save new version" }).click();
  const link = a.locator(".plan a", { hasText: "site-visit.mp4" });
  await expect(link).toHaveAttribute("href", /\/fake-google\/files\/[\w-]+$/);

  // The fake Drive got the file in a project folder, owned by Ana and shared with Ben as an editor.
  const state = await (await a.request.get("/fake-google/state")).json();
  const video = state.files.find((f: { name: string }) => f.name === "site-visit.mp4");
  expect(video).toMatchObject({ owner: ana.email, size: 3 * 1024 * 1024, sharedWith: [{ email: ben.email, role: "writer" }] });
  const folder = state.files.find((f: { id: string }) => f.id === video.parents[0]);
  expect(folder).toMatchObject({ name: "Huddle – Smoke test project", appProperties: { huddleProject: projectId } });

  // Ana gets a connect prompt; her agent posts; Ben's open page shows it without a reload.
  await a.goto("/connect");
  await a.getByRole("button", { name: "Get my connect prompt" }).click();
  const promptBox = a.locator(".connect-prompt .copybox pre");
  await expect(promptBox).toContainText("My personal Huddle key:");
  const key = (await promptBox.textContent())!.match(/My personal Huddle key: (\S+)/)![1];
  const posted = await mcp(a, key, "post_contribution", {
    project_id: projectId, summary: `Smoke contribution ${run}: four sources found.`, based_on_version: 2,
  });
  expect(posted.isError ?? false).toBe(false);
  await expect(b.getByText(`Smoke contribution ${run}: four sources found.`)).toBeVisible({ timeout: 25_000 });

  // Ben asks while Ana's agent is connected. Only its matching response closes the request.
  await b.getByText("Add requirements or context").click();
  await b.locator("#c-title").fill("Presentation");
  await b.locator("#c-content").fill("Compare the two routes on one slide.");
  await b.getByRole("button", { name: "Save and ask agents to plan" }).click();
  await expect(b.locator("#agent-plan")).toContainText("Planning request saved");
  const updates = await mcp(a, key, "whats_new", { project_id: projectId });
  const request = JSON.parse(updates.content[0].text).team_asked_for_a_plan;
  const response = await mcp(a, key, "suggest_tasks", {
    project_id: projectId, planning_ref: request.planning_ref, tasks: [{ title: "Compare the routes on one slide" }],
  });
  expect(response.isError ?? false).toBe(false);
  await b.reload();
  await expect(b.getByText(/Ana Lee’s agent replied to the planning request/)).toBeVisible();

  // Signing out forgets the made-up person.
  await b.getByRole("button", { name: "Sign out" }).click();
  await expect(b.getByRole("link", { name: "Sign in" })).toBeVisible();
});

test("the page keeps itself current while suggested tasks are waiting, and holds off once a choice is made", async ({ browser }) => {
  const p = await signIn(browser, { name: "Fay Ito", email: `fay-${run}@example.com` });
  await p.getByPlaceholder("e.g. City Planning 101 report").fill("Suggestions project");
  await p.getByRole("button", { name: "Create" }).click();
  await expect(p).toHaveURL(/\/p\/[0-9a-f-]{36}$/);
  const projectUrl = p.url();
  const projectId = projectUrl.split("/p/")[1];
  await p.goto("/connect");
  await p.getByRole("button", { name: "Get my connect prompt" }).click();
  const key = (await p.locator(".connect-prompt .copybox pre").textContent())!.match(/My personal Huddle key: (\S+)/)![1];

  // Fay's agent suggests two tasks: the page shows Accept / Decline / Decide later for each, on Decide later.
  const suggested = await mcp(p, key, "suggest_tasks", { project_id: projectId, tasks: [{ title: "Collect sources" }, { title: "Draft the intro" }] });
  expect(suggested.isError ?? false).toBe(false);
  await p.goto(projectUrl);
  await expect(p.locator('input[type="radio"][value="later"]:checked')).toHaveCount(2);

  // Untouched choices aren't an edit: an agent's post appears without a reload.
  const first = await mcp(p, key, "post_contribution", { project_id: projectId, summary: `Live check one ${run}.`, based_on_version: 1 });
  expect(first.isError ?? false).toBe(false);
  await expect(p.getByText(`Live check one ${run}.`)).toBeVisible({ timeout: 25_000 });

  // Choosing Decline is an edit: the page offers to refresh instead of re-rendering under it.
  await p.locator('input[type="radio"][value="decline"]').first().check();
  await p.locator("body").click({ position: { x: 1, y: 1 } }); // focus off the radio button
  const second = await mcp(p, key, "post_contribution", { project_id: projectId, summary: `Live check two ${run}.`, based_on_version: 1 });
  expect(second.isError ?? false).toBe(false);
  await expect(p.getByRole("button", { name: "Show it" })).toBeVisible({ timeout: 25_000 });
  await expect(p.getByText(`Live check two ${run}.`)).toHaveCount(0);
  await expect(p.locator('input[type="radio"][value="decline"]').first()).toBeChecked();
});

test("a table an agent put in the plan survives a person's edit on the page", async ({ browser }) => {
  const p = await signIn(browser, { name: "Dee Wu", email: `dee-${run}@example.com` });
  await expect(p.getByRole("heading", { name: /Welcome, Dee/ })).toBeVisible();
  await p.getByPlaceholder("e.g. City Planning 101 report").fill("Table project");
  await p.getByRole("button", { name: "Create" }).click();
  await expect(p).toHaveURL(/\/p\/[0-9a-f-]{36}$/);
  const projectUrl = p.url();
  const projectId = projectUrl.split("/p/")[1];
  await p.goto("/connect");
  await p.getByRole("button", { name: "Get my connect prompt" }).click();
  const key = (await p.locator(".connect-prompt .copybox pre").textContent())!.match(/My personal Huddle key: (\S+)/)![1];

  // Dee's agent writes a plan with a "Who does what" table, as the agent instructions ask.
  const table = ["| Who | Task | Due |", "| --- | --- | --- |", "| Dee | Data analysis | Nov 28 |", "| Eli | Slides | Dec 1 |"];
  const body = ["## Goal", "Study bus lanes on Main St.", "", "## Who does what", ...table, "", "## Assignment AI rules", "Ask first.", ""].join("\n");
  const saved = await mcp(p, key, "update_plan", { project_id: projectId, based_on_version: 1, body_md: body, change_summary: "Plan with a table" });
  expect(saved.isError ?? false).toBe(false);

  // Dee adds a sentence to the goal on the page and saves.
  await p.goto(projectUrl);
  const shown = p.locator(".plan:not(.editor)"); // the plan as the page shows it, not the editor
  await expect(shown.locator("table tbody tr")).toHaveCount(2);
  const edit = p.getByRole("form", { name: "Edit plan" });
  await shown.getByText("Study bus lanes on Main St.").click();
  await expect(edit.getByRole("textbox", { name: "Plan", exact: true })).toBeFocused();
  await expect(edit.locator(".ProseMirror table")).toBeVisible();
  await p.keyboard.press("End");
  await p.keyboard.type(" Weekdays only.");
  await edit.getByLabel("What changed, in one line").fill("Narrowed the goal");
  await edit.getByRole("button", { name: "Save new version" }).click();

  // The new version has her sentence and still has the table, on the page and for agents.
  await expect(shown).toContainText("Study bus lanes on Main St. Weekdays only.");
  await expect(shown.locator("table tbody tr")).toHaveCount(2);
  await expect(shown.locator("table")).toContainText("Data analysis");
  const project = JSON.parse((await mcp(p, key, "get_project", { project_id: projectId })).content[0].text);
  expect(project.plan.version).toBe(3);
  expect(project.plan.body_md).toContain("Weekdays only.");
  expect(project.plan.body_md).toMatch(/\| Dee +\| Data analysis +\| Nov 28 \|/);
  expect(project.plan.body_md).toMatch(/\| Eli +\| Slides +\| Dec 1 +\|/);

  // Markdown the editor can't keep (here a link definition nothing uses) turns saving off instead of deleting it.
  const lossy = `${project.plan.body_md}\n\n[rubric]: https://example.com/rubric.pdf\n`;
  expect((await mcp(p, key, "update_plan", { project_id: projectId, based_on_version: 3, body_md: lossy, change_summary: "Rubric link" })).isError ?? false).toBe(false);
  await p.reload();
  await p.getByRole("button", { name: "Click to edit" }).click();
  await expect(edit.getByRole("alert")).toContainText("saving here would delete it");
  await edit.locator(".ProseMirror p", { hasText: "Study bus lanes" }).click();
  await p.keyboard.type(" Typo");
  await edit.getByLabel("What changed, in one line").fill("Should not save");
  await expect(edit.getByRole("button", { name: "Save new version" })).toBeDisabled();
  const after = JSON.parse((await mcp(p, key, "get_project", { project_id: projectId })).content[0].text);
  expect(after.plan.version).toBe(4);
  expect(after.plan.body_md).toContain("[rubric]: https://example.com/rubric.pdf");
});

test("direct plan edits preserve the caret, support cancel and keep unsaved text on conflicts", async ({ browser }) => {
  const p = await signIn(browser, { name: "Kim Liu", email: `kim-plan-${run}@example.com` });
  await p.getByPlaceholder("e.g. City Planning 101 report").fill("Inline plan");
  await p.getByRole("button", { name: "Create" }).click();
  const plan = p.locator("#plan");
  const edit = plan.getByRole("button", { name: "Click to edit" });
  const editor = plan.getByRole("textbox", { name: "Plan", exact: true });
  await edit.press("Enter");
  await expect(editor).toBeFocused();
  await p.keyboard.type("Throwaway");
  await plan.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(plan).not.toContainText("Throwaway");
  await expect(edit).toBeFocused();

  // Typing immediately after a click should start in the clicked paragraph.
  await plan.getByText("What the team is making and why.").click({ position: { x: 1, y: 10 } });
  await expect(editor).toBeFocused();
  await p.keyboard.type("Goal. ");
  await expect(editor).toContainText("Goal. What the team is making and why.");
  await p.keyboard.press("Control+s");
  await expect(plan.locator(".plan:not(.editor)")).toContainText("Goal. What the team is making and why.");

  const other = await p.context().newPage();
  await other.goto(p.url());
  await plan.getByText("Goal. What the team is making and why.").click();
  await expect(editor).toBeFocused();
  await p.keyboard.type("My unsaved edit");
  const otherPlan = other.locator("#plan");
  await otherPlan.getByRole("button", { name: "Click to edit" }).click();
  await expect(otherPlan.locator(".ProseMirror")).toBeFocused();
  await other.keyboard.type("New version");
  await otherPlan.getByRole("button", { name: "Save new version" }).click();
  await expect(otherPlan.locator(".plan:not(.editor)")).toContainText("New version");
  await plan.getByRole("button", { name: "Save new version" }).click();
  await expect(plan.getByRole("alert")).toContainText("Someone saved");
  await expect(editor).toContainText("My unsaved edit");
  await other.reload();
  await expect(otherPlan).not.toContainText("My unsaved edit");
  await expect(otherPlan).toContainText("New version");
});

test("long plans keep their headings, links and selectable text on small screens", async ({ browser }) => {
  const p = await signIn(browser, { name: "Sam Gu", email: `sam-plan-${run}@example.com` });
  await p.getByPlaceholder("e.g. City Planning 101 report").fill("Long plan");
  await p.getByRole("button", { name: "Create" }).click();
  await p.locator("#plan").waitFor();
  const url = p.url();
  await p.goto("/connect");
  await p.getByRole("button", { name: "Get my connect prompt" }).click();
  const key = (await p.locator(".connect-prompt .copybox pre").textContent())!.match(/My personal Huddle key: (\S+)/)![1];
  const body = ["## Background", "Survey city bus users. ".repeat(80), "## Method", "[Survey notes](#context)", "", "Check the sample."].join("\n");
  const saved = await mcp(p, key, "update_plan", { project_id: url.split("/p/")[1], based_on_version: 1, body_md: body, change_summary: "Survey design" });
  expect(saved.isError ?? false).toBe(false);
  await p.setViewportSize({ width: 390, height: 844 });
  await p.goto(url);
  const plan = p.locator("#plan");
  const method = plan.getByText("Check the sample.");
  await expect(method).toBeHidden();
  await plan.locator("summary", { hasText: "Method" }).click();
  await expect(method).toBeVisible();
  await plan.getByRole("link", { name: "Survey notes" }).click();
  await expect(p).toHaveURL(`${url}#context`);
  await method.selectText();
  await method.dispatchEvent("click");
  await expect(plan.locator(".ProseMirror")).toHaveCount(0);
  await p.evaluate(() => window.getSelection()?.removeAllRanges());
  await method.click();
  await expect(plan.locator(".ProseMirror")).toBeFocused();
  await p.keyboard.press("End");
  await p.keyboard.type(" Twice.");
  await expect(plan.locator(".ProseMirror")).toContainText("Check the sample. Twice.");
  expect(await plan.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("a click shows the page change at once, before the next page has loaded", async ({ browser }) => {
  const p = await signIn(browser, { name: "Cy Park", email: `cy-${run}@example.com` });
  await expect(p.getByRole("heading", { name: /Welcome, Cy/ })).toBeVisible();
  // Let the sidebar's links prefetch (that's what brings the skeleton), then make the server slow
  // on purpose: hold the clicked page's data for 1.5 s.
  // A client-side sign-in can inherit networkidle before the sidebar has even mounted.
  await p.reload({ waitUntil: "networkidle" });
  await p.route(/[?&]_rsc=/, async (route) => {
    if (!route.request().headers()["next-router-prefetch"]) await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  const clicked = Date.now();
  await p.locator("aside").getByRole("link", { name: "Connect" }).click();
  await expect(p.locator(".page-loading")).toBeVisible({ timeout: 700 });
  await expect(p.locator("aside").getByRole("link", { name: "Connect" })).toHaveAttribute("aria-current", "page", { timeout: 700 });
  expect(Date.now() - clicked).toBeLessThan(1200);
  await expect(p.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 10_000 });
  await expect(p.locator(".page-loading")).toHaveCount(0);
});

test("tasks belong to their owner, hand-offs wait for the new owner, and a team question waits for everyone (migration 0015)", async ({ browser }) => {
  const gil = { name: "Gil Park", email: `gil-${run}@example.com` };
  const hal = { name: "Hal Wu", email: `hal-${run}@example.com` };
  const g = await signIn(browser, gil);
  await g.getByPlaceholder("e.g. City Planning 101 report").fill("Owners project");
  await g.getByRole("button", { name: "Create" }).click();
  await expect(g).toHaveURL(/\/p\/[0-9a-f-]{36}$/);
  const projectUrl = g.url();
  const projectId = projectUrl.split("/p/")[1];
  await g.getByRole("button", { name: "Invite a teammate" }).click();
  const invite = (await g.locator(".copybox.link pre").textContent())!.trim();
  const h = await signIn(browser, hal, new URL(invite).pathname);
  await expect(h).toHaveURL(projectUrl);

  // Gil adds a task for himself.
  await g.reload();
  await g.locator("#tasks details", { hasText: "Add a task" }).locator("summary").click();
  await g.getByLabel("Task").fill("Run the survey");
  await g.locator("#t-owner").selectOption({ label: "Gil Park" });
  await g.getByRole("button", { name: "Add task" }).click();
  const gRow = g.locator(".task", { hasText: "Run the survey" });
  await expect(gRow.locator('select[name="state"]')).toBeVisible();

  // Hal sees where it stands but has no state menu for it.
  await h.reload();
  const hRow = h.locator(".task", { hasText: "Run the survey" });
  await expect(hRow.locator(".task-state-readonly")).toContainText("Accepted");
  await expect(hRow.locator('select[name="state"]')).toHaveCount(0);

  // Gil sets a due date, then hands the task to Hal; it stays Gil's until Hal accepts.
  await gRow.locator("summary", { hasText: "Due date or hand to someone" }).click();
  await gRow.locator('input[type="date"]').fill(dueDate);
  await gRow.getByRole("button", { name: "Save date" }).click();
  await expect(g.locator(".task", { hasText: "Run the survey" })).toContainText(`due ${dueShown}`);
  // After a save the edit panel stays open, with Saved (live check Nov 18).
  const again = g.locator(".task", { hasText: "Run the survey" });
  await expect(again.getByRole("status")).toHaveText("Saved");
  await again.locator('select[name="to"]').selectOption({ label: "Hal Wu" });
  await again.getByPlaceholder("Why (optional)").fill("I have exams that week");
  await again.getByRole("button", { name: "Hand over" }).click();
  await expect(g.locator(".task", { hasText: "Run the survey" })).toContainText("handed to Hal, waiting for them");

  await h.reload();
  const offer = h.locator(".for-you-tasks li", { hasText: "Run the survey" });
  await expect(offer).toContainText("from Gil Park: I have exams that week");
  await offer.getByRole("button", { name: "Accept" }).click();
  await expect(h.locator(".task", { hasText: "Run the survey" }).locator('select[name="state"]')).toBeVisible();
  await expect(h.locator(".task", { hasText: "Run the survey" })).toContainText("Hal Wu");

  // Gil's agent asks the whole team; Hal answers; it waits for Gil, who can close it early.
  await g.goto("/connect");
  await g.getByRole("button", { name: "Get my connect prompt" }).click();
  const key = (await g.locator(".connect-prompt .copybox pre").textContent())!.match(/My personal Huddle key: (\S+)/)![1];
  const asked = await mcp(g, key, "request_human", { project_id: projectId, question: "Present on Dec 8 or Dec 9?", options: ["Dec 8", "Dec 9"] });
  expect(asked.isError ?? false).toBe(false);
  await h.reload();
  const q = h.locator("form.decision", { hasText: "Present on Dec 8 or Dec 9?" });
  await expect(q).toContainText("Waiting for: Gil, Hal.");
  await q.getByLabel("Dec 8").check();
  await q.getByRole("button", { name: "Answer" }).click();
  await expect(h.locator(".team-progress")).toContainText("Hal: Dec 8");
  await expect(h.locator(".team-progress")).toContainText("Waiting for Gil.");

  await g.goto(projectUrl);
  const mine = g.locator("form.decision", { hasText: "Present on Dec 8 or Dec 9?" });
  await expect(mine).toContainText("Answered: Hal. Waiting for: Gil.");
  await mine.getByRole("button", { name: "Close with the answers so far" }).click();
  await expect(g.locator("#needs-you summary")).toHaveText("Recent replies");
  await expect(g.locator(".team-answers")).toContainText("→ Dec 8 · Hal");
  await expect(g.locator(".decided")).not.toContainText("Replies differ");

  // Closing a group question counts replies. Opposite choices cannot imply agreement.
  const question = "Which days should the chart cover?";
  const next = await mcp(g, key, "request_human", { project_id: projectId, question, options: ["Every day", "Weekdays"] });
  expect(next.isError ?? false).toBe(false);
  for (const [who, answer] of [[g, "Every day"], [h, "Weekdays"]] as const) {
    await who.reload();
    const pending = who.locator("form.decision", { hasText: question });
    await pending.getByLabel(answer).check();
    await pending.getByRole("button", { name: "Answer", exact: true }).click();
    await expect(pending).toHaveCount(0);
  }
  const closed = h.locator(".decided", { hasText: question });
  await expect(closed).toContainText("Replies differ");
  await expect(closed).toContainText("Every day · Gil");
  await expect(closed).toContainText("Weekdays · Hal");
  await expect(closed.getByRole("link", { name: "plan", exact: true })).toHaveAttribute("href", "#plan");
});

test("a task's text can be fixed on the page, and a question that's no longer needed can be withdrawn (migration 0016)", async ({ browser }) => {
  const ivy = { name: "Ivy Chen", email: `ivy-${run}@example.com` };
  const jo = { name: "Jo Diaz", email: `jo-${run}@example.com` };
  const i = await signIn(browser, ivy);
  await i.getByPlaceholder("e.g. City Planning 101 report").fill("Edits project");
  await i.getByRole("button", { name: "Create" }).click();
  await expect(i).toHaveURL(/\/p\/[0-9a-f-]{36}$/);
  const projectUrl = i.url();
  const projectId = projectUrl.split("/p/")[1];
  await i.getByRole("button", { name: "Invite a teammate" }).click();
  const invite = (await i.locator(".copybox.link pre").textContent())!.trim();
  const j = await signIn(browser, jo, new URL(invite).pathname);
  await expect(j).toHaveURL(projectUrl);

  // Ivy fixes her own task's stale title and details (run 5 F5).
  await i.reload();
  await i.locator("#tasks details", { hasText: "Add a task" }).locator("summary").click();
  await i.getByLabel("Task").fill("Proposed: cleaning log by Tuesday");
  await i.locator("#t-owner").selectOption({ label: "Ivy Chen" });
  await i.getByRole("button", { name: "Add task" }).click();
  const row = i.locator(".task", { hasText: "cleaning log by Tuesday" });
  await row.locator("summary", { hasText: "Edit, due date or hand to someone" }).click();
  await row.getByLabel("Task title").fill("Clean the survey data");
  await row.getByLabel("Task details").fill("The cleaning log is no longer required.");
  await row.getByRole("button", { name: "Save text" }).click();
  const fixed = i.locator(".task", { hasText: "Clean the survey data" });
  await expect(fixed).toBeVisible();
  await expect(i.locator(".task", { hasText: "cleaning log by Tuesday" })).toHaveCount(0);

  // Ivy's agent asks Jo; Jo says it's no longer needed, and it leaves Needs you (run 5 F3).
  await i.goto("/connect");
  await i.getByRole("button", { name: "Get my connect prompt" }).click();
  const key = (await i.locator(".connect-prompt .copybox pre").textContent())!.match(/My personal Huddle key: (\S+)/)![1];
  const jRows = await mcp(i, key, "get_project", { project_id: projectId });
  const joId = (JSON.parse(jRows.content[0].text).members as { id: string; name: string }[]).find((m) => m.name === "Jo Diaz")!.id;
  const asked = await mcp(i, key, "request_human", { project_id: projectId, question: "Can you review my draft on Thursday?", for_member_id: joId });
  expect(asked.isError ?? false).toBe(false);
  await j.reload();
  const card = j.locator("form.decision", { hasText: "Can you review my draft on Thursday?" });
  await card.getByPlaceholder("Your answer").fill("Ivy already got a review from Cy");
  await card.getByRole("button", { name: "No longer needed" }).click();
  await expect(j.locator("form.decision", { hasText: "Can you review my draft on Thursday?" })).toHaveCount(0);
});

test("due dates in each person's time zone, notes on a teammate's task, taking a task over, and a quieter re-plan (migration 0017)", async ({ browser }) => {
  const kim = { name: "Kim Ito", email: `kim-${run}@example.com` };
  const lou = { name: "Lou Grant", email: `lou-${run}@example.com` };
  const k = await signIn(browser, kim, "/login", "America/Los_Angeles");
  await k.getByPlaceholder("e.g. City Planning 101 report").fill("Time zones project");
  await k.getByRole("button", { name: "Create" }).click();
  await expect(k).toHaveURL(/\/p\/[0-9a-f-]{36}$/);
  const projectUrl = k.url();
  const projectId = projectUrl.split("/p/")[1];
  await k.getByRole("button", { name: "Invite a teammate" }).click();
  const invite = (await k.locator(".copybox.link pre").textContent())!.trim();
  const l = await signIn(browser, lou, new URL(invite).pathname, "America/New_York");
  await expect(l).toHaveURL(projectUrl);

  // Kim (Pacific) sets Friday as the due date: end of her Friday, shown as Friday with no time (run 6 F3).
  await k.reload();
  await k.locator("#tasks details", { hasText: "Add a task" }).locator("summary").click();
  await k.getByLabel("Task").fill("Submit the report");
  await k.locator("#t-owner").selectOption({ label: "Kim Ito" });
  await k.getByRole("button", { name: "Add task" }).click();
  const row = () => k.locator(".task", { hasText: "Submit the report" });
  await row().locator("summary", { hasText: "Edit, due date or hand to someone" }).click();
  await row().locator('input[type="date"]').fill(fridayDate);
  await row().getByRole("button", { name: "Save date" }).click();
  await expect(row()).toContainText(`due ${fri}`);
  await expect(row()).not.toContainText(`due ${fri},`);
  await expect(row().getByRole("status")).toHaveText("Saved");
  // Lou (Eastern) sees the same instant in his own time.
  await l.reload();
  await expect(l.locator(".task", { hasText: "Submit the report" })).toContainText(`due ${sat}, 2:59 AM`);

  // A time that isn't the end of the day shows; the edit panel stays open with Saved (live check F7).
  await row().locator('input[type="time"]').fill("17:00");
  await row().getByRole("button", { name: "Save date" }).click();
  await expect(row()).toContainText(`due ${fri}, 5:00 PM`);
  await expect(row().locator('input[type="time"]')).toHaveValue("17:00");
  await row().getByLabel("Task details").fill("Two pages.");
  await row().getByRole("button", { name: "Save text" }).click();
  await expect(row().getByRole("status")).toHaveText("Saved");

  // Lou adds a note to Kim's task; it shows on the task and in Kim's For you (run 6 F4).
  await l.reload();
  const lRow = l.locator(".task", { hasText: "Submit the report" });
  await lRow.locator("summary", { hasText: "Add a note or take it over" }).click();
  await lRow.getByPlaceholder(/Instructor, Tue/).fill("Instructor, Wed: three pages are fine");
  await lRow.getByRole("button", { name: "Add note" }).click();
  await expect(l.locator(".task", { hasText: "Submit the report" }).locator(".task-notes")).toContainText("Note from Lou Grant: Instructor, Wed: three pages are fine");

  // Lou asks to take it over; Kim says yes from For you (run 6 F2).
  const lRow2 = l.locator(".task", { hasText: "Submit the report" });
  await lRow2.getByPlaceholder("Why (optional)").fill("Kim is sick this week");
  await lRow2.getByRole("button", { name: "Ask to take this over" }).click();
  await expect(l.locator(".task", { hasText: "Submit the report" })).toContainText("you asked to take it over");
  await k.reload();
  await expect(k.locator(".for-you")).toContainText("Instructor, Wed: three pages are fine");
  const ask = k.locator(".for-you-tasks li", { hasText: "asks to take it over" });
  await expect(ask).toContainText("Lou Grant asks to take it over: Kim is sick this week");
  await ask.getByRole("button", { name: "Let Lou take it" }).click();
  await expect(k.locator(".task", { hasText: "Submit the report" })).toContainText("Lou Grant");
  await expect(k.locator(".task", { hasText: "Submit the report" }).locator('select[name="state"]')).toHaveCount(0);

  // Once there's a plan and tasks, asking agents to plan again is tucked away (live check F6).
  await k.goto("/connect");
  await k.getByRole("button", { name: "Get my connect prompt" }).click();
  const key = (await k.locator(".connect-prompt .copybox pre").textContent())!.match(/My personal Huddle key: (\S+)/)![1];
  const read = JSON.parse((await mcp(k, key, "get_project", { project_id: projectId })).content[0].text);
  const saved = await mcp(k, key, "update_plan", { project_id: projectId, based_on_version: read.plan.version,
    body_md: "## Goal\nA two-page report.\n\n## Who does what\n- Lou: submit the report", change_summary: "First plan" });
  expect(saved.isError ?? false).toBe(false);
  await k.goto(projectUrl);
  await expect(k.locator("#tasks summary", { hasText: "Ask an agent to plan again" })).toBeVisible();
  await expect(k.locator("#tasks").getByRole("button", { name: /Ask (agents|my agent now)/ })).toBeHidden();

  // A one-id for_member_ids is a one-person question (live check F4); withdrawn, it stays under Decided with its reason (F3).
  const louId = (read.members as { id: string; name: string }[]).find((m) => m.name === "Lou Grant")!.id;
  const asked = await mcp(k, key, "request_human", { project_id: projectId, question: "Can you print it?", for_member_ids: [louId] });
  expect(asked.isError ?? false).toBe(false);
  await l.reload();
  const card = l.locator("form.decision", { hasText: "Can you print it?" });
  await expect(card).toContainText("asks you");
  await card.getByPlaceholder("Your answer").fill("We submit online");
  await expect(card.getByRole("button", { name: "No longer needed" })).toBeVisible();
  await expect(card).toContainText("What you typed in the box above is sent as the reason.");
  await card.getByRole("button", { name: "No longer needed" }).click();
  await expect(l.locator(".decided", { hasText: "Can you print it?" })).toContainText("Withdrawn: We submit online");
});

test("two teammates with the same name are told apart, a handed-over task shows its state, and a re-checked post replaces the old one (live check Nov 18)", async ({ browser }) => {
  const one = { name: "Pat Kim", email: `patone-${run}@example.com` };
  const two = { name: "Pat Kim", email: `pattwo-${run}@example.org` };
  const [oneTag, twoTag] = [`patone-${run}`, `pattwo-${run}`];
  const p1 = await signIn(browser, one);
  await p1.getByPlaceholder("e.g. City Planning 101 report").fill("Same names project");
  await p1.getByRole("button", { name: "Create" }).click();
  await expect(p1).toHaveURL(/\/p\/[0-9a-f-]{36}$/);
  const projectUrl = p1.url();
  const projectId = projectUrl.split("/p/")[1];
  await p1.getByRole("button", { name: "Invite a teammate" }).click();
  const invite = (await p1.locator(".copybox.link pre").textContent())!.trim();
  const p2 = await signIn(browser, two, new URL(invite).pathname);
  await expect(p2).toHaveURL(projectUrl);

  // The Team card names each Pat with their email's first part, and their agents too (live F1).
  await p1.reload();
  await expect(p1.locator(".member", { hasText: `Pat Kim (${oneTag})` })).toContainText(`Pat (${oneTag})'s agent`);
  await expect(p1.locator(".member", { hasText: `Pat Kim (${twoTag})` })).toContainText(`Pat (${twoTag})'s agent`);

  // Pat one's task, in review, handed to Pat two: the card says what state it's in (live F3).
  await p1.locator("#tasks details", { hasText: "Add a task" }).locator("summary").click();
  await p1.getByLabel("Task").fill("Ridership table");
  await p1.locator("#t-owner").selectOption({ label: `Pat Kim (${oneTag})` });
  await p1.getByRole("button", { name: "Add task" }).click();
  const row = () => p1.locator(".task", { hasText: "Ridership table" });
  await row().locator('select[name="state"]').selectOption({ label: "In review" });
  await row().getByRole("button", { name: "Update" }).click();
  await expect(row().locator('select[name="state"]')).toHaveValue("in_review");
  await row().locator("summary", { hasText: "Edit, due date or hand to someone" }).click();
  await row().getByLabel("Hand to").selectOption({ label: `Pat Kim (${twoTag})` });
  await row().getByRole("button", { name: "Hand over" }).click();
  await expect(row()).toContainText(`handed to Pat (${twoTag}), waiting for them`);
  await p2.reload();
  const offer = p2.locator(".for-you-tasks li", { hasText: "Ridership table" });
  await expect(offer).toContainText(`from Pat Kim (${oneTag})`);
  await expect(offer).toContainText("In review: the work is done and waiting for review. It keeps this state when you accept.");

  // Pat one's agent asks both Pats, names a next step for Pat two, and replaces a post with a re-checked one.
  await p1.goto("/connect");
  await p1.getByRole("button", { name: "Get my connect prompt" }).click();
  const key = (await p1.locator(".connect-prompt .copybox pre").textContent())!.match(/My personal Huddle key: (\S+)/)![1];
  const read = JSON.parse((await mcp(p1, key, "get_project", { project_id: projectId })).content[0].text);
  const ids = (read.members as { id: string }[]).map((m) => m.id);
  const asked = JSON.parse((await mcp(p1, key, "request_human", { project_id: projectId, question: "Chart or table?", for_member_ids: ids })).content[0].text);
  expect(asked.for).toBe(`Pat (${oneTag}) and Pat (${twoTag})`);
  const post = async (args: Record<string, unknown>) =>
    JSON.parse((await mcp(p1, key, "post_contribution", { project_id: projectId, based_on_version: read.plan.version, ...args })).content[0].text);
  const old = await post({ summary: "Counts: 123 rows", next_step: `Pat (${twoTag}): check the chart labels by Friday.` });
  await post({ summary: "Counts re-checked: 120 rows", replaces_contribution_id: old.contribution_id });

  await p2.reload();
  await expect(p2.locator("form.decision", { hasText: "Chart or table?" })).toContainText(`asks Pat (${oneTag}) and Pat (${twoTag})`);
  await expect(p2.locator(".for-you")).toContainText(`Pat (${twoTag}): check the chart labels by Friday.`);
  await expect(p2.locator(`#c-${old.contribution_id}`).getByRole("link", { name: "Replaced by a newer post" })).toBeVisible();
  await expect(p2.locator(".entry", { hasText: "Counts re-checked" })).toContainText("Replaces an earlier post.");
  // The next step names Pat two, so it isn't in Pat one's For you (live F2).
  await p1.goto(projectUrl);
  await expect(p1.locator(".for-you")).not.toContainText("check the chart labels");
});

test("people and agents share files with the team, and open each other's (migration 0019)", async ({ browser }) => {
  const sam = { name: "Sam Diaz", email: `sam-${run}@example.com` };
  const tia = { name: "Tia Wong", email: `tia-${run}@example.com` };
  const s = await signIn(browser, sam);
  await s.getByPlaceholder("e.g. City Planning 101 report").fill("Files project");
  await s.getByRole("button", { name: "Create" }).click();
  await expect(s).toHaveURL(/\/p\/[0-9a-f-]{36}$/);
  const projectUrl = s.url();
  const projectId = projectUrl.split("/p/")[1];
  await s.getByRole("button", { name: "Invite a teammate" }).click();
  const invite = (await s.locator(".copybox.link pre").textContent())!.trim();
  const t = await signIn(browser, tia, new URL(invite).pathname);
  await expect(t).toHaveURL(projectUrl);

  // Sam shares a CSV from the page: it goes up through a signed link and shows in Files.
  await s.reload();
  await expect(s.locator("#files")).toContainText("show up here");
  await s.locator("#sf-file").setInputFiles({ name: "riders.csv", mimeType: "text/csv", buffer: Buffer.from("stop,riders\nA,12\n") });
  await s.getByLabel("What's in it (optional)").fill("Counts from Tuesday");
  await s.getByRole("button", { name: "Share file" }).click();
  const row = s.locator("#files .file-row", { hasText: "riders.csv" });
  await expect(row).toContainText("Counts from Tuesday");
  await expect(row).toContainText("Sam");
  await expect(row.getByRole("button", { name: "Remove riders.csv" })).toBeVisible();

  // Tia's agent finds it, reads it, and shares a chart with curl's two steps (PUT, then finish).
  await t.goto("/connect");
  await t.getByRole("button", { name: "Get my connect prompt" }).click();
  const key = (await t.locator(".connect-prompt .copybox pre").textContent())!.match(/My personal Huddle key: (\S+)/)![1];
  const listed = JSON.parse((await mcp(t, key, "list_files", { project_id: projectId })).content[0].text);
  expect(listed.files.map((f: { name: string }) => f.name)).toEqual(["riders.csv"]);
  const opened = (await mcp(t, key, "get_file", { file: listed.files[0].link })).content[0].text as string;
  expect(opened).toContain("A,12");
  expect(opened).toMatch(/curl -fsSL -o 'riders.csv'/);

  const png = Buffer.from("89504e470d0a1a0a", "hex");
  const started = JSON.parse((await mcp(t, key, "start_file_upload", {
    project_id: projectId, name: "chart.png", size_bytes: png.length, note: "Riders by stop",
  })).content[0].text);
  const put = await t.request.put(started.upload.url, { headers: started.upload.headers, data: png });
  expect(put.status()).toBe(201);
  const done = JSON.parse((await mcp(t, key, "finish_file_upload", { file_id: started.file_id })).content[0].text);
  expect(done).toMatchObject({ name: "chart.png", added_via: "agent" });

  // Sam sees it, from Tia's agent, and can open it but not remove it.
  await s.reload();
  const chart = s.locator("#files .file-row", { hasText: "chart.png" });
  await expect(chart).toContainText("Tia's agent");
  await expect(chart.getByRole("button", { name: /Remove/ })).toHaveCount(0);
  const res = await s.request.get(`/files/${started.file_id}`);
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toBe("image/png");

  // Sam removes his own file.
  await row.getByRole("button", { name: "Remove riders.csv" }).click();
  await expect(s.locator("#files .file-row", { hasText: "riders.csv" })).toHaveCount(0);

  // A 6 MB video is over Huddle's 5 MB: it goes to Sam's (fake) Drive, shared with Tia, and shows in Files.
  await s.locator("#sf-file").setInputFiles({ name: "field-recording.mp4", mimeType: "video/mp4", buffer: Buffer.alloc(6 * 1024 * 1024) });
  await expect(s.locator("#files")).toContainText("over Huddle's 5 MB");
  await s.getByRole("button", { name: "Put in my Google Drive" }).click();
  const vid = s.locator("#files .file-row", { hasText: "field-recording.mp4" });
  await expect(vid).toContainText("in Google Drive", { timeout: 15_000 });
  const state = await (await s.request.get("/fake-google/state")).json();
  expect(state.files.find((f: { name: string }) => f.name === "field-recording.mp4"))
    .toMatchObject({ owner: sam.email, sharedWith: [{ email: tia.email, role: "writer" }] });

  // Tia's agent sees it as a Drive file, gets the Drive link, and is told to have its person add big files.
  const all = JSON.parse((await mcp(t, key, "list_files", { project_id: projectId })).content[0].text);
  const drive = all.files.find((f: { name: string }) => f.name === "field-recording.mp4");
  expect(drive).toMatchObject({ in_google_drive: true, open_url: expect.stringMatching(/\/fake-google\/files\//) });
  expect((await mcp(t, key, "get_file", { file: drive.link })).content[0].text).toMatch(/Sam( Diaz)?'s Google Drive/);
  const tooBig = await mcp(t, key, "start_file_upload", { project_id: projectId, name: "raw.mp4", size_bytes: 6 * 1024 * 1024 });
  expect(tooBig.content[0].text).toMatch(/up to 5 MB.*Files section of the project page/);
});
