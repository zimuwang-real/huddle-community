"use client";

import { useEffect, useState } from "react";
import { useFormStatus } from "react-dom";
import { useText } from "./Language";

/** The timer only enables the button. A paid run always requires a click. */
export function PlanningRetry({ delayMs, retry }: { delayMs: number; retry: boolean }) {
  const t = useText();
  const [ready, setReady] = useState(delayMs <= 0);
  const { pending } = useFormStatus();
  useEffect(() => {
    if (ready) return;
    const timer = window.setTimeout(() => setReady(true), delayMs);
    return () => window.clearTimeout(timer);
  }, [delayMs, ready]);

  return (
    <>
      <button className="secondary small" type="submit" disabled={!ready || pending} aria-describedby="retry-cost">
        {pending ? t("Sending…", "正在发送…") : retry ? t("Retry with Claude", "用 Claude 重试") : t("Ask my agent now", "立即请我的智能体规划")}
      </button>
      <span className="hint" id="retry-cost" aria-live="polite">
        {!ready && t("Available 2 minutes after the request. ", "发出请求 2 分钟后可重试。")}
        {t("Each run uses your Claude credits.", "每次运行都会消耗你的 Claude 额度。")}
      </span>
    </>
  );
}
