"use client";

import { useActionState, useRef, useState } from "react";
import { Icon } from "@/components/Icon";
import { Dictation } from "@/components/Dictation";
import { useText } from "@/components/Language";
import { shareWork } from "./actions";

export function TaskPrompt({ text }: { text: string }) {
  const t = useText();
  const [status, setStatus] = useState<"ready" | "copied" | "manual">("ready");
  const details = useRef<HTMLDetailsElement>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setStatus("copied");
    } catch {
      if (details.current) details.current.open = true;
      setStatus("manual");
    }
  }
  return (
    <div className="task-prompt">
      <div className="row">
        <button type="button" onClick={copy}>
          <Icon name={status === "copied" ? "check" : "copy"} />
          {status === "copied" ? t("Copy again", "再次复制") : t("Copy task prompt", "复制任务提示词")}
        </button>
        <a href="/connect#choose-app" target="_blank" rel="noopener" className="small">{t("Connect an AI app", "连接 AI 应用")} ↗</a>
      </div>
      <p role="status" className="small">
        {status === "copied" && t("Copied. Paste it into your connected AI chat to start.", "已复制。粘贴到已连接的 AI 对话中即可开始。")}
        {status === "manual" && t("Select and copy the prompt below, then paste it into your AI chat.", "请手动复制下面的提示词，再粘贴到 AI 对话中。")}
      </p>
      <details ref={details}>
        <summary>{t("Show prompt", "查看提示词")}</summary>
        <pre tabIndex={0}>{text}</pre>
      </details>
    </div>
  );
}

export function ShareWork({ project, task, version, source }: {
  project: string; task: string; version: number;
  source: { id: string; author: string; byAgent: boolean } | null;
}) {
  const t = useText();
  const [error, action, pending] = useActionState(shareWork, null);
  // Keep the person's text on a failed post, a language switch or a source change.
  const [draft, setDraft] = useState({ summary: "", link: "", title: "", next_step: "" });
  const dirty = Object.values(draft).some(Boolean);
  const [startedOn, setStartedOn] = useState(version);
  const field = (name: keyof typeof draft) => ({
    name, value: draft[name], readOnly: pending,
    onChange: (event: React.ChangeEvent<HTMLTextAreaElement | HTMLInputElement>) => {
      if (!dirty) setStartedOn(version);
      setDraft({ ...draft, [name]: event.target.value });
    },
  });
  const errors = {
    invalid: t("Check your text and use a full web address for any link.", "请检查正文和链接，链接需要完整的网址。"),
    duplicate: t("This work was already shared. Post just what changed.", "这项成果已分享过。请只写新变化。"),
    changed: t("You no longer have this open task. Save a copy and check the project.", "这项任务已结束或已转交。请先复制内容，再回到项目查看。"),
    rate_limited: t("Please wait a moment before posting again.", "请稍等片刻再分享。"),
    failed: t("Couldn’t share your work. Try again.", "暂时无法分享，请重试。"),
  };
  return (
    <form action={action} data-dirty={dirty || undefined} className="task-share">
      <input type="hidden" name="project_id" value={project} />
      <input type="hidden" name="task_id" value={task} />
      <input type="hidden" name="version" value={dirty ? startedOn : version} />
      <div className="row spread">
        <label htmlFor="my-work">{t("What did you do and why?", "你做了什么，为什么？")}</label>
        <Dictation targetId="my-work" disabled={pending} />
      </div>
      <textarea {...field("summary")} id="my-work" className="short" rows={4} maxLength={1500} required
        placeholder={t("Share a draft, result or decision…", "写下初稿、成果或决定…")} />
      {source && <label className="row small cite-post">
        <input type="checkbox" key={source.id} defaultChecked name="source_id" value={source.id} />
        {source.byAgent ? t(`Link to ${source.author}’s agent post`, `附上${source.author}的智能体成果链接`)
          : t(`Link to ${source.author}’s post`, `附上${source.author}的成果链接`)}
      </label>}
      <details>
        <summary>{t("Add a link or next step", "添加链接或下一步")}</summary>
        <label>{t("Link to your work", "作品链接")}<input {...field("link")} type="url" maxLength={2000} placeholder="https://" /></label>
        {draft.link && <label>{t("Link title", "链接标题")}<input {...field("title")} maxLength={300} /></label>}
        <label>{t("Who can use it next?", "下一步谁会用到？")}
          <textarea {...field("next_step")} className="short" rows={2} maxLength={3000}
            placeholder={t("Name a teammate and what they can do next.", "写下队友的名字和接下来可以做的事。")} />
        </label>
      </details>
      {dirty && startedOn !== version && <p className="notice">{t(
        `You started on plan v${startedOn}. Review v${version} before sharing.`,
        `你开始时是计划 v${startedOn}。分享前，请核对最新的 v${version}。`)}</p>}
      {error && <p className="notice" role="alert">{errors[error]}</p>}
      <div className="row spread">
        <span className="hint">{t("Visible to the team and connected agents with access.", "团队及有权限的智能体可见。")}</span>
        <button type="submit" disabled={pending || !draft.summary.trim()}>
          {pending ? t("Sharing…", "正在分享…") : t("Share with team", "分享给团队")}
        </button>
      </div>
    </form>
  );
}
