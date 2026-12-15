import { expect, test } from "vitest";
import { textFor } from "@/lib/language";
import { TASK_STATE_LABEL } from "@/lib/task-state";
import { modeLabel } from "@/services/agents";

const en = textFor(false);
const zh = textFor(true);

test("both interface languages cover every task state and agent access level", () => {
  for (const [id, label] of Object.entries(TASK_STATE_LABEL)) {
    expect(en.taskState(id)).toBe(label);
    expect(zh.taskState(id)).toMatch(/\p{Script=Han}/u);
  }
  for (const [id, label] of Object.entries(modeLabel)) {
    expect(en.mode(id)).toBe(label);
    expect(zh.mode(id)).toMatch(/\p{Script=Han}/u);
  }
  expect(zh.taskState("new-state")).toEqual("new-state");
  expect(zh.mode("new-mode")).toEqual("new-mode");
});

test("language affects dates and recognized Huddle notices only", () => {
  const then = new Date(Date.now() - 300_000);
  expect(en.ago(then)).toBe("5 min ago");
  expect(zh.ago(then)).toBe("5 分钟前");
  expect(zh.ago(null)).toBeNull();
  expect(zh.ago(new Date())).toBe("刚刚");
  expect(zh.error("The plan can't be empty.")).toBe("计划不能为空。");
  expect(zh.error("Claude answered with error 503. Try again in a minute.")).toContain("503");
  expect(zh.error("this invite link is invalid or expired")).toContain("已过期");
  for (const message of ["constructor", "__proto__", "Slide 3 · 周五", "Unknown error"]) {
    expect(zh.error(message)).toBe(message);
  }
});
