import { expect, test, type Page } from "@playwright/test";

// Replace both native APIs before Huddle loads. These tests never access a microphone.
async function openHome(page: Page, supported = true) {
  await page.addInitScript(available => {
    class Recognition {
      lang = "";
      onresult?: (event: unknown) => void;
      onerror?: (event: { error: string }) => void;
      onend?: () => void;
      start() {
        document.body.dataset.mic = "started";
        document.body.dataset.speechLanguage = this.lang;
        window.addEventListener("dictate", event => {
          const { text, error, interim } = (event as CustomEvent).detail;
          if (error) return this.onerror?.({ error });
          this.onresult?.({ results: [{ 0: { transcript: text }, isFinal: !interim }] });
          if (!interim) this.onend?.();
        });
      }
      stop() { document.body.dataset.mic = "stopped"; }
      abort() { document.body.dataset.mic = "aborted"; }
    }
    Object.assign(window, { SpeechRecognition: undefined, webkitSpeechRecognition: available ? Recognition : undefined });
  }, supported);
  await page.goto("/fake-google/sign-in");
  if (await page.locator("details").getAttribute("open") === null) await page.locator("summary").click();
  await page.getByLabel("Name").fill("Mai Wu");
  await page.getByLabel("Email").fill(`voice-${Date.now()}@example.com`);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.locator("#new-title")).toBeVisible();
}

const say = (page: Page, text: string, interim = false) => page.evaluate(detail => {
  window.dispatchEvent(new CustomEvent("dictate", { detail }));
}, { text, interim });

async function start(page: Page, target: string) {
  await page.locator(`button[aria-controls="${target}"]`).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("may send audio");
  await dialog.getByRole("button", { name: "Start listening" }).click();
  await expect(dialog).toContainText("Listening");
}

test("the Chinese interface requests Mandarin recognition and keeps the transcript as a draft", async ({ page }) => {
  await openHome(page);
  await page.getByRole("button", { name: "中文" }).click();
  await page.getByRole("button", { name: "语音输入" }).click();
  await expect(page.getByRole("dialog")).toContainText("语音识别服务");
  await page.getByRole("button", { name: "开始说话" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-speech-language", "zh-CN");
  await say(page, "校园交通调研");
  await expect(page.locator("#new-title")).toHaveValue("校园交通调研");
  await expect(page.getByRole("button", { name: "创建项目" })).toBeVisible();
});

test("voice typing inserts only final words into the selected field or plan without saving", async ({ page }) => {
  await openHome(page);
  const input = page.locator("#new-title");
  await input.fill("Campus safety report");
  await input.evaluate((el: HTMLInputElement) => el.setSelectionRange(7, 13));
  await start(page, "new-title");
  await say(page, "bus", true);
  await expect(page.getByRole("dialog")).toContainText("bus");
  await expect(input).toHaveValue("Campus safety report");
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.locator("body")).toHaveAttribute("data-mic", "stopped");
  await say(page, "transit");
  await expect(input).toHaveValue("Campus transit report");
  await page.locator("#new button[type=submit]").click();
  await page.locator("#tasks summary", { hasText: "Add a task" }).click();
  await page.locator("#context summary", { hasText: "Add requirements" }).click();
  for (const [target, text] of [["t-title", "Make slides"], ["t-desc", "Cover night buses"], ["c-content", "Use six slides"]]) {
    await start(page, target);
    await say(page, text);
    await expect(page.locator("#" + target)).toHaveValue(text);
  }

  await page.locator("#plan .plan").first().click();
  await page.getByRole("toolbar").getByRole("button", { name: "Dictate" }).click();
  await page.getByRole("button", { name: "Start listening" }).click();
  await say(page, "Review <b>weekday</b> routes");
  await expect(page.locator("#plan .ProseMirror")).toContainText("Review <b>weekday</b> routes");
  await page.getByRole("form", { name: "Edit plan" }).getByRole("button", { name: "Cancel" }).click();
  await expect(page.locator("#plan")).not.toContainText("weekday");
  await expect(page.locator("#t-title")).toHaveValue("Make slides");
});

test("voice typing requires consent and ignores results after cancellation, hiding or permission denial", async ({ page }) => {
  await openHome(page);
  const dialog = page.getByRole("dialog");
  await page.locator("button[aria-controls=new-title]").click();
  await expect(dialog).toBeVisible();
  expect(await page.locator("body").getAttribute("data-mic")).toBeNull();
  await dialog.getByRole("button", { name: "Start listening" }).click();
  await page.keyboard.press("Escape");
  await expect(page.locator("body")).toHaveAttribute("data-mic", "aborted");
  await say(page, "discard this");
  await start(page, "new-title");
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("dictate", { detail: { error: "not-allowed" } })));
  await expect(dialog).toContainText("Microphone access was blocked");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await start(page, "new-title");
  await say(page, "x".repeat(201));
  await expect(dialog).toContainText("longer than this field allows");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await start(page, "new-title");
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { value: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.locator("body")).toHaveAttribute("data-mic", "aborted");
  await say(page, "late transcript");
  await expect(dialog).toBeHidden();
  await expect(page.locator("#new-title")).toHaveValue("");
});

test("without browser speech recognition, typing and keyboard dictation remain available", async ({ page }) => {
  await openHome(page, false);
  await page.locator("button[aria-controls=new-title]").click();
  await expect(page.getByRole("dialog")).toContainText("keyboard");
  await expect(page.getByRole("button", { name: "Start listening" })).toHaveCount(0);
  await page.getByRole("button", { name: "Close" }).click();
  await page.locator("#new-title").fill("Hand typed");
  await expect(page.locator("#new-title")).toHaveValue("Hand typed");
});
