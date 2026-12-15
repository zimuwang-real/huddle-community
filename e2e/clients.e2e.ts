import { expect, test } from "@playwright/test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

test("visitors get public app instructions and can sign in without losing their choice", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/connect");
  const picker = page.getByLabel("Which app do you use?");
  for (const [app, text] of [["gemini", "httpUrl"], ["kimi", "/mcp-config login huddle"],
    ["muse", "streamable_http"], ["dsh", "credential:HUDDLE_KEY"], ["other", "Streamable HTTP"]]) {
    await picker.selectOption(app);
    await expect(page.locator("#choose-app")).toContainText(text);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  }
  await picker.selectOption("trae");
  await page.getByRole("button", { name: "中文" }).click();
  await expect(page.getByLabel("你使用哪个应用？")).toHaveValue("trae");
  await expect(page.getByRole("link", { name: "登录后连接" })).toHaveAttribute("href", "/login?next=%2Fconnect%3Fapp%3Dtrae");
  await expect(page.locator("#choose-app")).not.toContainText("hk_");
});

test("private settings connect through a real MCP client and revoking one leaves another app active", async ({ page }) => {
  // Local fictional credentials stay in memory, never on the machine's clipboard.
  await page.addInitScript(() => {
    let content = "";
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (s: string) => { content = s; }, readText: async () => content },
    });
  });
  await page.goto("/fake-google/sign-in");
  if (await page.locator("details").getAttribute("open") === null) await page.locator("summary").click();
  await page.getByLabel("Name").fill("Kai");
  await page.getByLabel("Email").fill(`clients-${Date.now()}@example.com`);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByLabel("Name your first project").fill("Team slides");
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.locator("#plan")).toBeVisible();
  await page.goto("/connect?app=workbuddy");
  const setup = page.locator("#choose-app");
  const apps = page.locator("#apps");
  await expect(apps.locator(".app-row")).toHaveCount(0);
  async function pair(id: string) {
    await setup.getByRole("combobox").selectOption(id);
    await setup.getByRole("button", { name: "Create private key" }).click();
    await setup.getByRole("button", { name: "Copy private settings" }).click();
    await expect(setup.getByRole("button", { name: "Copied" })).toBeVisible();
    const text = await page.evaluate(() => navigator.clipboard.readText());
    const { url, headers } = JSON.parse(text).mcpServers.huddle;
    expect(url).toBe(new URL("/mcp", page.url()).href);
    await expect(page.locator("body")).not.toContainText("hk_");
    await setup.getByRole("button", { name: "Done" }).click();
    const client = new Client({ name: id, version: "1.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
    return client;
  }
  const first = await pair("workbuddy");
  const second = await pair("trae");
  try {
    const list = async (c: Client) => JSON.stringify((await c.callTool({ name: "list_projects", arguments: {} })).content);
    expect(await list(first)).toContain("Team slides");
    expect(await list(second)).toContain("Team slides");
    await page.reload();
    await expect(apps.locator(".app-row")).toHaveCount(2);
    await apps.locator(".app-row", { hasText: "WorkBuddy" }).getByRole("button", { name: "Disconnect" }).click();
    await expect(apps.locator(".app-row")).toHaveCount(1);
    await expect(list(first)).rejects.toThrow();
    expect(await list(second)).toContain("Team slides");
  } finally {
    await Promise.all([first.close(), second.close()]);
  }
});
