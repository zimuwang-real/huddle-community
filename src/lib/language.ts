import { TASK_STATE_LABEL } from "./task-state";
import { ago } from "./time";
import { translateError } from "./messages";

export const LANGUAGE_COOKIE = "huddle_language";

const states: Record<string, string> = {
  proposed: "待确认", accepted: "已接受", in_progress: "进行中", waiting: "等待中",
  in_review: "待审核", done: "已完成", cancelled: "已取消", declined: "已拒绝",
};
const modes: Record<string, [string, string]> = {
  active: ["Active", "可读写"], read_only: ["Read-only", "只读"], paused: ["Paused", "已暂停"],
};

function createText(zh: boolean) {
  // Only select the UI copy supplied by the caller. Never transform shared content.
  function t<A, B>(english: A, chinese: B): A | B {
    return zh ? chinese : english;
  }
  return Object.assign(t, {
    zh,
    ago: (date: Date | string | null) => ago(date, zh),
    taskState: (state: string) => Object.hasOwn(states, state) ? (zh ? states : TASK_STATE_LABEL)[state] : state,
    mode: (mode: string) => Object.hasOwn(modes, mode) ? modes[mode][zh ? 1 : 0] : mode,
    error: (message: string) => zh ? translateError(message) : message,
  });
}

export type Translate = ReturnType<typeof createText>;
const english = createText(false);
const chinese = createText(true);

export function textFor(zh: boolean): Translate {
  return zh ? chinese : english;
}
