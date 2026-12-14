"use client";
import { useActionState } from "react";
import Link from "next/link";
import { createConnectPromptAction, type ConnectPromptState } from "@/app/actions";
import { CopyBox } from "./CopyButton";
import { useText } from "./Language";

/**
 * One button that makes a connect prompt. The prompt carries a new personal
 * key, so it's shown only once; pressing again makes another.
 */
export function ConnectPrompt() {
  const t = useText();
  const [state, action, pending] = useActionState<ConnectPromptState>(createConnectPromptAction, {});
  return (
    <div className="connect-prompt">
      {state.prompt ? (
        <>
          <p className="small" style={{ marginTop: 0 }}>
            {t(
              <>Copy this and paste it into a normal chat with <strong>Claude Code</strong>, <strong>Codex</strong> or <strong>Cursor</strong>. Your agent sets itself up and tells you when it&apos;s done.</>,
              <>复制下面的提示词，粘贴到 <strong>Claude Code</strong>、<strong>Codex</strong> 或 <strong>Cursor</strong> 的聊天窗口。智能体会自行完成设置并告诉你。</>,
            )}
          </p>
          <CopyBox text={state.prompt} title={t("Connect prompt", "连接提示词")} />
          <p className="hint">
            {t(
              <>It contains a private key for your agent, shown only now. Don&apos;t share it; if it leaks, revoke it under <Link href="/connect#apps">Your connected AI apps</Link>.</>,
              <>提示词包含智能体的专用密钥，只会显示这一次。请勿转发。如果密钥泄露，请立即在<Link href="/connect#apps">已连接的 AI 应用</Link>中断开连接。</>,
            )}
          </p>
        </>
      ) : (
        <form action={action}>
          <button type="submit" disabled={pending}>{pending ? t("Making your prompt…", "正在生成提示词…") : t("Get my connect prompt", "获取连接提示词")}</button>
        </form>
      )}
      {state.error && <div className="notice">{t.error(state.error)}</div>}
    </div>
  );
}
