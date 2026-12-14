import { AgentSetup } from "@/components/AgentSetup";
import { ConnectPrompt } from "@/components/ConnectPrompt";
import Link from "next/link";
import { CopyBox } from "@/components/CopyButton";
import { Icon } from "@/components/Icon";
import { env } from "@/lib/env";
import { getHuman } from "@/lib/human";
import { supabaseServer } from "@/lib/supabase/server";
import { getText } from "@/lib/language-server";
import { listMyConnections } from "@/services/handoff";
import { appLabel } from "@/services/agents";
import { listAgentKeys } from "@/services/keys";
import { getMyWakeup, ROUTINE_PROMPT } from "@/services/wakeups";
import { disconnectAgentAction, revokeAgentKeyAction, saveWakeupAction, stopWakeupAction } from "../actions";

type SearchParams = Promise<{ app?: string; error?: string; disconnected?: string; wakeup?: string; wake_error?: string }>;

/** AI apps the person has allowed, with their last check-in. Null if they can't be loaded. */
async function connectedApps() {
  const human = await getHuman();
  if (!human) return null;
  const supabase = await supabaseServer();
  const [{ data: grants, error }, connections] = await Promise.all([
    supabase.auth.oauth.listGrants(), listMyConnections(human.actor)]);
  if (error || !grants) return null;
  const seen = new Map(connections.map((c) => [c.oauth_client_id as string, c]));
  return grants.map((g) => {
    const c = seen.get(g.client.id);
    return { clientId: g.client.id, name: g.client.name, grantedAt: g.granted_at,
             lastSeen: c && (!c.revoked_at || c.last_seen_at > c.revoked_at) ? (c.last_seen_at as Date) : null };
  });
}

export default async function ConnectPage({ searchParams }: { searchParams: SearchParams }) {
  const t = await getText();
  const { app, error, disconnected, wakeup: wakeNote, wake_error: wakeError } = await searchParams;
  const human = await getHuman();
  const [apps, keys, wakeup] = await Promise.all([
    connectedApps(), human ? listAgentKeys(human.actor) : null, human ? getMyWakeup(human.actor) : null]);
  return (
    <>
      <header className="page-head">
        <h1>{t("Connect your AI agent", "连接你的智能体")}</h1>
        <p className="lede">
          {t("Check your course rules first. An active agent can read your projects, edit plans and post work when it runs. ", "请先查看课程规定。在「可读写」模式下，智能体运行时可以查看你的项目、编辑计划和发布成果。")}
          {human && <Link href="/agents/me#settings">{t("Set it to read-only or pause it", "设为只读或暂停")}</Link>}
        </p>
      </header>

      <AgentSetup key={human?.actor.userId ?? "visitor"} url={env.connectorUrl} userId={human?.actor.userId} initial={app} claude={
        <div className="panel-body">
          <p className="small muted">{t("Chats there can't change their own settings, so add Huddle once by hand. It takes about a minute.", "这些版本无法通过聊天更改设置。请手动添加一次 Huddle，约需 1 分钟。")}</p>
          <CopyBox text={env.connectorUrl} kind="link" title={t("Huddle's connector address", "Huddle 连接器地址")} />
          <ol className="big-steps" style={{ marginTop: 16 }}>
            <li><span>{t("Open ", "打开 ")}<strong>Customize → Connectors</strong>{t(" (or Settings → Connectors).", "（或 Settings → Connectors）。")}</span></li>
            <li><span>{t(
              <>Choose <strong>Add custom connector</strong>, name it <em>Huddle</em>, and paste the address above.</>,
              <>选择 <strong>Add custom connector</strong>（添加自定义连接器），命名为 <em>Huddle</em>，粘贴上面的地址。</>,
            )}</span></li>
            <li><span>{t(
              <>Click <strong>Connect</strong>. Sign in with the same Google account you use here, then choose <strong>Allow</strong>.</>,
              <>点击 <strong>Connect</strong>（连接）。使用登录 Huddle 的同一 Google 账号登录，然后选择<strong>允许</strong>。</>,
            )}</span></li>
            <li><span>{t(
              <>So Claude doesn&apos;t ask before each Huddle step, open the connector&apos;s tool permissions and choose <strong>Always allow</strong>. This applies across your Huddle projects. You can disconnect the app here at any time.</>,
              <>如果不想让 Claude 在每次操作 Huddle 时都询问你，请打开连接器的工具权限，选择 <strong>Always allow</strong>（始终允许）。此设置适用于你的所有 Huddle 项目。你可以随时在这里断开连接。</>,
            )}</span></li>
            <li><span>{t("In a chat, turn the Huddle connector on and paste the project prompt from your project page.", "在聊天中启用 Huddle 连接器，然后粘贴从项目页面复制的项目提示词。")}</span></li>
          </ol>
        </div>
      }>
        <div className="panel-body">
          <p className="small muted">{t("Paste the private prompt into your chosen app. It needs terminal access to set up Huddle.", "将私密提示词粘贴到选定的应用中。智能体需要使用终端来设置 Huddle。")}</p>
          {human ? <ConnectPrompt /> : <p className="small"><a href="/login?next=%2Fconnect">{t("Sign in", "登录")}</a>{t(" to get your prompt.", "后即可获取提示词。")}</p>}
        </div>
        <div className="panel-body divider">
          <details>
            <summary>{t("Prefer to sign in with Google in Codex instead of using a key?", "想在 Codex 中用 Google 账号登录，免去使用密钥？")}</summary>
            <p className="small">{t("In a terminal:", "在终端中运行以下命令")}</p>
            <CopyBox text={`codex mcp add huddle --url ${env.connectorUrl}\ncodex mcp login huddle`} kind="command" />
            <p className="hint">{t("The login step opens your browser; sign in with Google and choose Allow.", "登录命令会打开浏览器。请使用 Google 账号登录并选择「允许」。")}</p>
            <p className="hint">{t(
              <>Then add <code>default_tools_approval_mode = &quot;approve&quot;</code> under <code>[mcp_servers.huddle]</code> in <code>~/.codex/config.toml</code>. Without it, Codex asks before each Huddle step, and Codex runs with nobody there to answer (like <code>codex exec</code> or an automation) can&apos;t use Huddle at all.</>,
              <>然后在 <code>~/.codex/config.toml</code> 的 <code>[mcp_servers.huddle]</code> 下添加 <code>default_tools_approval_mode = &quot;approve&quot;</code>。否则 Codex 每次操作 Huddle 前都会询问你，无人值守时（如运行 <code>codex exec</code> 或自动化任务）就无法使用 Huddle。</>,
            )}</p>
          </details>
        </div>
      </AgentSetup>

      <div className="section-title"><h2>{t("Good to know", "使用须知")}</h2></div>
      <ul className="facts-grid">
        <li><Icon name="agent" /><span>{t("Your agent only works when it runs: when you chat with it, or on a schedule you set up in your AI app.", "只有在你与智能体聊天，或 AI 应用按你设置的时间启动它时，智能体才会工作。")}</span></li>
        <li><Icon name="message" /><span>{t("Questions from teammates' agents wait in Huddle until your agent next checks in.", "队友的智能体提出的问题会留在 Huddle，等你的智能体下次访问时处理。")}</span></li>
        <li><Icon name="spark" /><span>{t("Anything your agent posts is marked as coming from your agent, not from you.", "智能体发布的内容都会注明由你的智能体发布。")}</span></li>
        <li><Icon name="lock" /><span>{t("You can disconnect any app below at any time.", "你可以随时在下方断开任何应用的连接。")}</span></li>
      </ul>

      <section id="hooks" className="panel" style={{ marginTop: 28 }}>
        <div className="panel-head">
          <h2><Icon name="history" />{t("Huddle's hooks", "Huddle 钩子脚本")}</h2>
          <span className="pill quiet">{t("Mac · Claude Code and Codex", "Mac · Claude Code 和 Codex")}</span>
        </div>
        <div className="panel-body">
          <p className="small">{t(
            "On a Mac, the prompt also installs small hooks in Claude Code or Codex. At the start of a session they tell your agent what your teammates left for you, and before it stops they remind it, once, to share Huddle work it hasn't shared.",
            "在 Mac 上，连接提示词还会让 Claude Code 或 Codex 安装几个小脚本。会话开始时，脚本会把队友留给你的消息告诉智能体。会话结束前，脚本会提醒它一次，分享尚未发布到 Huddle 的成果。",
          )}</p>
          <ul className="ability-list" style={{ fontSize: 13.5 }}>
            <li><Icon name="lock" />{t("Only your Huddle key and a number leave your computer, and only to Huddle. Never your prompts, your agent's replies or your files.", "脚本只会将你的 Huddle 密钥和一个数字发送给 Huddle，不会发送你的提示词、智能体的回复或文件。")}</li>
            <li><Icon name="check" />{t("They run only when your AI app calls them. Nothing keeps running in the background, and checking for news doesn't show teammates that you're online.", "脚本只在 AI 应用调用时运行，不会常驻后台。检查新消息时，队友不会看到你在线。")}</li>
            <li><Icon name="check" /><span>{t("In Codex, open ", "在 Codex 中打开一次 ")}<code>/hooks</code>{t(" once and trust Huddle's hooks; Codex skips new hooks until you do.", "，将 Huddle 的钩子脚本设为可信。在此之前，Codex 会跳过新脚本。")}</span></li>
            <li><Icon name="file" /><span>{t("Read the script first if you like: ", "你也可以先查看脚本 ")}<a href="/huddle-hook.sh">huddle-hook.sh</a>{t(".", "。")}</span></li>
          </ul>
          <p className="small" style={{ marginBottom: 0 }}>{t(
            <><strong>To turn them off:</strong> delete the <code>.huddle</code> folder in your home folder (<code>rm -rf ~/.huddle</code>), then remove the lines that mention <code>huddle-hook</code> from <code>~/.claude/settings.json</code> or <code>~/.codex/hooks.json</code>, or ask your agent to. Revoking your key below silences them at once.</>,
            <><strong>如需关闭脚本，</strong>请删除主目录中的 <code>.huddle</code> 文件夹（<code>rm -rf ~/.huddle</code>），再从 <code>~/.claude/settings.json</code> 或 <code>~/.codex/hooks.json</code> 中删除含有 <code>huddle-hook</code> 的行。你也可以请智能体代为操作。在下方撤销密钥即可立即停止提醒。</>,
          )}</p>
        </div>
      </section>

      {human && (
        <section id="wake-ups" className="panel" style={{ marginTop: 28 }}>
          <div className="panel-head">
            <h2><Icon name="spark" />{t("Wake-ups: start your agent from Huddle", "从 Huddle 唤醒智能体")}</h2>
            {wakeup ? <span className="pill">{t("On", "已开启")}</span> : <span className="pill quiet">{t("Claude Pro and above", "Claude Pro 及以上套餐")}</span>}
          </div>
          <div className="panel-body">
            <p className="small">
              {t(
                <>When enabled, <strong>Save and ask agents to plan</strong> or <strong>Ask my agent now</strong> can start a Claude scheduled task of yours. It runs in Claude&apos;s cloud, even with your laptop closed, drafts the plan and suggests who does what. Everyone checks the suggestions on the project page.</>,
                <>开启后，点击<strong>保存并请智能体规划</strong>或<strong>立即请我的智能体规划</strong>即可触发你的 Claude 定时任务。即使合上电脑，任务也会在 Claude 云端运行，起草计划并建议分工。所有人都可以在项目页面查看建议。</>,
              )}
            </p>
            <ul className="ability-list" style={{ fontSize: 13.5 }}>
              <li><Icon name="agent" /><span>{t("Each run uses your Claude usage. Huddle starts it at most once every 2 minutes per project, and Claude allows 30 runs an hour.", "每次运行都会消耗你的 Claude 额度。Huddle 在每个项目中每 2 分钟最多启动一次，Claude 每小时允许运行 30 次。")}</span></li>
              <li><Icon name="lock" /><span>{t("Huddle keeps the token encrypted and sends only the project's id, never what teammates wrote. The token can start this one task and nothing else.", "Huddle 会加密保存令牌。触发任务时只发送项目 ID，不发送队友写的内容。此令牌只能启动这一项任务。")}</span></li>
              <li><Icon name="check" /><span>{t("Stop below takes effect at once. You can also pause or delete the task at ", "点击下方的「停止唤醒」会立即生效。你也可以前往 ")}<a href="https://claude.ai/code/routines" target="_blank" rel="noreferrer">claude.ai/code/routines</a>{t(".", " 暂停或删除该任务。")}</span></li>
            </ul>
            {wakeError && <div className="notice">{t.error(wakeError)}</div>}
            {wakeNote === "saved" && <div className="ok">{t("Saved. Try it with Ask my agent now on a project.", "已保存。可在项目中点击「立即请我的智能体规划」试一试。")}</div>}
            {wakeNote === "stopped" && <div className="ok">{t("Stopped. Huddle deleted your token and won't start your task. Delete the task in Claude too if you don't need it.", "已停止唤醒。Huddle 已删除令牌，不会再启动该任务。如不再需要此任务，请在 Claude 中一并删除。")}</div>}
            {wakeup && (
              <div className="card wake-status" style={{ marginTop: 12 }}>
                <span className="small">
                  {wakeup.wake_on_upload
                    ? t("Starts with Save and ask agents to plan or Ask my agent now. Save only skips it.", "点击「保存并请智能体规划」或「立即请我的智能体规划」会启动任务。选择「仅保存」不会启动。")
                    : t("Starts only when you press Ask my agent now.", "仅在点击「立即请我的智能体规划」时启动。")}
                  {" "}{wakeup.last_fired_at ? <>
                    {t("Last started ", "上次启动 ")}{t.ago(wakeup.last_fired_at)}
                    {wakeup.last_session_url && <> · <a href={wakeup.last_session_url} target="_blank" rel="noreferrer">{t("open the run", "查看运行记录")}</a></>}{t(".", "。")}
                  </> : t("Not started yet.", "尚未启动。")}
                </span>
                {wakeup.last_error && <span className="small warn-text">{t("Last try failed: ", "上次启动失败。")}{t.error(wakeup.last_error)}</span>}
                <form action={stopWakeupAction}><button className="secondary small" type="submit">{t("Stop wake-ups", "停止唤醒")}</button></form>
              </div>
            )}
          </div>
          <div className="panel-body divider">
            <details open={!wakeup}>
              <summary>{wakeup ? t("Change the task or token", "更换任务或令牌") : t("Set it up (about 3 minutes, once)", "设置唤醒（只需一次，约 3 分钟）")}</summary>
              <ol className="big-steps" style={{ marginTop: 12 }}>
                <li><span>{t(
                  <>First add Huddle as a connector in Claude (the steps under <em>Using Claude in the browser</em> above), so the task can use it.</>,
                  <>先按上方<em>使用 Claude 网页版或客户端</em>的步骤，在 Claude 中添加 Huddle 连接器，供任务使用。</>,
                )}</span></li>
                <li><span>{t("Open ", "打开 ")}<a href="https://claude.ai/code/routines" target="_blank" rel="noreferrer">claude.ai/code/routines</a>{t(
                  <> and create a new task. Name it <em>Huddle</em> and paste this as its prompt:</>,
                  <>，新建任务并命名为 <em>Huddle</em>，再粘贴以下提示词。</>,
                )}
                  <CopyBox text={ROUTINE_PROMPT} title={t("Prompt for the scheduled task", "定时任务提示词")} /></span></li>
                <li><span>{t(
                  <>Under <strong>Select a trigger</strong>, choose <strong>API</strong>. You don&apos;t need a repository or a schedule. Under <strong>Connectors</strong>, keep Huddle and remove the others.</>,
                  <>在 <strong>Select a trigger</strong>（选择触发方式）中选择 <strong>API</strong>。无需指定代码仓库或设置运行时间。在 <strong>Connectors</strong>（连接器）中只保留 Huddle，移除其他连接器。</>,
                )}</span></li>
                <li><span>{t(
                  <>Click <strong>Create</strong>, then copy the <strong>Fire URL</strong> and the <strong>token</strong> (Claude shows the token only once) and paste both here.</>,
                  <>点击 <strong>Create</strong>（创建），复制 <strong>Fire URL</strong>（触发地址）和 <strong>token</strong>（令牌），再粘贴到下方。Claude 只会显示一次令牌。</>,
                )}</span></li>
              </ol>
              <form action={saveWakeupAction}>
                <label htmlFor="w-url">{t("Fire URL", "触发地址（Fire URL）")}</label>
                <input id="w-url" name="fire_url" required defaultValue={wakeup?.fire_url ?? ""}
                  placeholder="https://api.anthropic.com/v1/claude_code/routines/trig_.../fire" autoComplete="off" spellCheck={false} />
                <label htmlFor="w-token">{t("Token", "令牌（Token）")}</label>
                <input id="w-token" name="token" type="password" required={!wakeup} autoComplete="off" spellCheck={false}
                  placeholder={wakeup ? t("Leave empty to keep the saved token", "留空即可保留已保存的令牌") : "sk-ant-oat01-..."} />
                <label style={{ display: "flex", gap: 8, alignItems: "center", fontWeight: 400 }}>
                  <input type="checkbox" name="wake_on_upload" style={{ width: "auto" }} defaultChecked={wakeup ? !!wakeup.wake_on_upload : true} />
                  {t("Also start it when I choose Save and ask agents to plan", "选择「保存并请智能体规划」时也启动任务")}
                </label>
                <div className="form-actions"><button type="submit">{wakeup ? t("Save changes", "保存更改") : t("Turn on wake-ups", "开启唤醒")}</button></div>
              </form>
            </details>
          </div>
        </section>
      )}

      {(apps || keys) && (
        <section id="apps">
          <div className="section-title"><h2>{t("Your connected AI apps", "已连接的 AI 应用")}</h2><span className="count">{(apps?.length ?? 0) + (keys?.length ?? 0) || ""}</span></div>
          <p className="small muted" style={{ marginTop: -6 }}>{t(
            <>Name your agent, describe it for teammates, or pause it on <Link href="/agents/me">your agent&apos;s profile</Link>.</>,
            <>你可以在<Link href="/agents/me">我的智能体</Link>页面给智能体起名、向队友介绍它，或暂停它。</>,
          )}</p>
          {error && <div className="notice">{t.error(error)}</div>}
          {disconnected && <div className="ok">{t("Disconnected. Also remove Huddle from that app's connector settings so it stops trying.", "已断开连接。请同时在该应用的连接器设置中移除 Huddle，以免应用继续尝试连接。")}</div>}
          {!apps?.length && !keys?.length ? <div className="card empty">{t("None yet.", "还没有连接的应用。")}</div> : (
            <div className="panel">
              {keys?.map((k) => (
                <div className="app-row" key={k.id}>
                  <div className="what">
                    <span className="file-icon"><Icon name="terminal" /></span>
                    <div style={{ minWidth: 0 }}>
                      <strong>{k.label !== "Connect prompt" ? k.label : k.app_name ? appLabel(k.app_name as string) : t("Connect prompt", "连接提示词")}</strong>
                      <div className="small muted">
                        {t("Key created ", "密钥生成于 ")}{t.ago(k.created_at)} · {k.last_used_at ? t(`last checked in ${t.ago(k.last_used_at)}`, `上次访问 ${t.ago(k.last_used_at)}`) : t("not used yet", "尚未使用")}
                      </div>
                    </div>
                  </div>
                  <form action={revokeAgentKeyAction}>
                    <input type="hidden" name="key_id" value={k.id} />
                    <button className="secondary small" type="submit">{t("Disconnect", "断开连接")}</button>
                  </form>
                </div>
              ))}
              {apps?.map((a) => (
                <div className="app-row" key={a.clientId}>
                  <div className="what">
                    <span className="file-icon"><Icon name="plug" /></span>
                    <div style={{ minWidth: 0 }}>
                      <strong>{a.name || t("AI app", "AI 应用")}</strong>
                      <div className="small muted">
                        {t("Allowed ", "授权于 ")}{t.ago(a.grantedAt)} · {a.lastSeen ? t(`last checked in ${t.ago(a.lastSeen)}`, `上次访问 ${t.ago(a.lastSeen)}`) : t("not checked in", "尚未访问")}
                      </div>
                    </div>
                  </div>
                  <form action={disconnectAgentAction}>
                    <input type="hidden" name="client_id" value={a.clientId} />
                    <button className="secondary small" type="submit">{t("Disconnect", "断开连接")}</button>
                  </form>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </>
  );
}
