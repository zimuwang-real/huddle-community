"use client";

import { useState, useTransition, type ReactNode } from "react";
import { createClientKeyAction } from "@/app/actions";
import { clients, clientSettings, isClient, privateSettings, type ClientId } from "@/lib/mcp-clients";
import { CopyBox } from "./CopyButton";
import { useText } from "./Language";
import { Icon } from "./Icon";

type Props = { url: string; userId?: string; initial?: string; children: ReactNode; claude: ReactNode };

export function AgentSetup({ url, userId, initial, children, claude }: Props) {
  const t = useText();
  const [choice, setChoice] = useState(isClient(initial) ? initial : "prompt");
  const [pending, start] = useTransition();
  const [secret, setSecret] = useState("");
  const [error, setError] = useState("");
  const [copy, setCopy] = useState<"ready" | "copied" | "manual">("ready");

  function select(next: string) {
    setSecret("");
    setError("");
    setCopy("ready");
    setChoice(next);
  }

  function create(client: ClientId) {
    if (!userId || pending || secret) return;
    start(async () => {
      try {
        const result = await createClientKeyAction(client, userId);
        if ("key" in result) setSecret(privateSettings(client, url, result.key));
        else setError(result.error);
      } catch {
        setError("Couldn't confirm key creation. Check your connected apps before trying again.");
      }
    });
  }

  async function copyPrivate() {
    try {
      await navigator.clipboard.writeText(secret);
      setCopy("copied");
    } catch {
      setCopy("manual");
    }
  }

  const client = isClient(choice) ? clients[choice] : null;
  const label = choice === "dsh" ? t("Copy key", "复制密钥") : choice === "other" ?
    t("Copy header value", "复制请求头的值") : t("Copy private settings", "复制私密配置");
  const privateSetup = isClient(choice) && (
    <div className="private-setup">
      <p className="small">
        {t("This key lets the app act as your agent across projects, within your existing limits. Keep it out of chats and shared files. ",
          "应用可凭此密钥在现有权限内作为你的智能体访问各个项目。请勿将密钥粘贴到聊天或共享文件中。")}
        <a href="#apps">{t("Manage access", "管理连接")}</a>
      </p>
      {userId ? secret ? (
        <>
          <div className="form-actions">
            <button type="button" onClick={copyPrivate}>
              <Icon name={copy === "copied" ? "check" : "copy"} size={15} />
              {copy === "copied" ? t("Copied", "已复制") : label}
            </button>
            <button type="button" className="secondary" onClick={() => select(choice)}>{t("Done", "完成")}</button>
          </div>
          {copy === "manual" && (
            <label>{t("Clipboard unavailable. Select and copy privately.", "剪贴板不可用，请在安全的环境下手动复制。")}
              <textarea readOnly value={secret} onFocus={e => e.currentTarget.select()} />
            </label>
          )}
          <p role="status" className="hint">{t("Copy before leaving or switching apps. You can disconnect this key below.", "离开页面或切换应用前请先复制。你可以随时在下方撤销这个密钥。")}</p>
        </>
      ) : (
        <button type="button" disabled={pending} onClick={() => create(choice)}>
          {pending ? t("Creating…", "正在生成…") : t("Create private key", "生成专用密钥")}
        </button>
      ) : (
        <a className="button" href={`/login?next=${encodeURIComponent(`/connect?app=${choice}`)}`}>{t("Sign in to connect", "登录后连接")}</a>
      )}
      {error && <p role="alert" className="notice">{t.error(error)}</p>}
    </div>
  );

  return (
    <section className="panel agent-setup" id="choose-app">
      <div className="panel-head">
        <h2><Icon name="plug" /><label htmlFor="client">{t("Which app do you use?", "你使用哪个应用？")}</label></h2>
        <select id="client" value={choice} disabled={pending} onChange={e => select(e.target.value)}>
          <option value="prompt">{t("Claude Code, Codex or Cursor", "Claude Code、Codex 或 Cursor")}</option>
          <option value="claude">{t("Claude web or desktop", "Claude 网页版或桌面版")}</option>
          {Object.entries(clients).map(([id, app]) =>
            <option key={id} value={id}>{id === "other" ? t("Other MCP app", "其他 MCP 应用") : app.name}</option>)}
        </select>
      </div>
      {choice === "prompt" && children}
      {choice === "claude" && claude}
      {client && isClient(choice) && (
        <div key={choice} className="panel-body">
          {"login" in client ? (
            <>
              <p className="small">{t("Add Huddle to your personal ", "在个人配置文件 ")}<code>{client.path}</code>
                {t(" settings. Keep your other servers. Restart the app and sign in with the same account you use here.", " 中添加 Huddle，保留其他服务器。重启应用后，请用登录 Huddle 的同一账号授权。")}</p>
              <CopyBox text={clientSettings(choice, url)} title={t("Settings · JSON", "配置 · JSON")} />
              <CopyBox text={client.login} title={choice === "muse" ? t("In your terminal", "在终端中运行") : t(`In ${client.name}`, `在 ${client.name} 中运行`)} />
              <details>
                <summary>{t("Can’t sign in through the browser?", "无法通过浏览器授权？")}</summary>
                <p className="small">{t("Replace only Huddle’s entry with the private settings below.", "用下方的私密配置替换原来的 Huddle 条目，保留其他服务器。")}</p>
                {privateSetup}
              </details>
            </>
          ) : (
            <>
              {choice === "workbuddy" && <p className="small">{t(
                "In WorkBuddy desktop, open Connectors → Custom connector. Paste the private JSON into the MCP settings and enable Huddle in your chat.",
                "在 WorkBuddy 桌面版中打开「专家·技能·连接器」→「连接器」→「自定义连接器」。把私密 JSON 配置粘贴到 MCP 设置，并在对话中启用 Huddle。")}</p>}
              {choice === "trae" && <p className="small">{t(
                "In TRAE desktop, open Settings → MCP → Add → Add manually. Paste the private JSON into personal settings. Enable Huddle for your agent.",
                "在 TRAE 桌面版中打开「设置」→「MCP」→「添加」→「手动添加」。把私密 JSON 粘贴到个人设置，并为智能体启用 Huddle。")}</p>}
              {choice === "dsh" && <>
                <p className="small">{t(
                  "With MCP Manager and credentials enabled, append this entry to your profile’s cordis.patch.yml. Store the key separately as HUDDLE_KEY in your credentials provider.",
                  "启用 MCP Manager 和凭据服务后，在个人配置的 cordis.patch.yml 中追加以下条目。请把密钥单独保存到凭据服务中，名称为 HUDDLE_KEY。")}</p>
                <CopyBox text={clientSettings(choice, url)} title="cordis.patch.yml" />
              </>}
              {choice === "other" && <>
                <p className="small">{t(
                  "Add a Streamable HTTP server named huddle. Use browser sign-in if offered. Otherwise add an Authorization header with the private value below.",
                  "添加名为 huddle 的 Streamable HTTP 服务器。如果支持浏览器授权，请登录。否则，请使用下方的私密值设置 Authorization 请求头。")}</p>
                <CopyBox text={url} kind="link" title={t("Server URL", "服务器地址")} />
              </>}
              {privateSetup}
            </>
          )}
          <p className="hint">{t("In a new chat, ask your agent to list your Huddle projects. These apps only check in when you run them. ",
            "打开新对话，让智能体列出你的 Huddle 项目。这些应用只会在运行时访问 Huddle。")}
            {client.docs && <a href={client.docs} target="_blank" rel="noreferrer">{t("Setup guide", "配置指南")} ↗</a>}
          </p>
        </div>
      )}
    </section>
  );
}
