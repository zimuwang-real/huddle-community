"use client";
import { useState } from "react";
import { Icon } from "./Icon";
import { useText } from "./Language";

const icons = { prompt: "message", command: "terminal", link: "link" } as const;

/** Text to copy: a prompt to paste into an AI app, a terminal command, or a link. */
export function CopyBox({ text, kind = "prompt", title }: { text: string; kind?: keyof typeof icons; title?: string }) {
  const t = useText();
  const [copied, setCopied] = useState(false);
  const titles = { prompt: t("Prompt", "提示词"), command: t("Terminal", "终端"), link: t("Link", "链接") };
  return (
    <div className={`copybox ${kind}`}>
      <div className="copybox-head">
        <span><Icon name={icons[kind]} size={14} />{title ?? titles[kind]}</span>
        <button
          type="button"
          className="copy"
          aria-live="polite"
          onClick={async () => {
            await navigator.clipboard.writeText(text);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          <Icon name={copied ? "check" : "copy"} size={14} />{copied ? t("Copied", "已复制") : t("Copy", "复制")}
        </button>
      </div>
      <pre>{text}</pre>
    </div>
  );
}
