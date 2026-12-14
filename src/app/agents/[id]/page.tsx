import { notFound } from "next/navigation";
import Link from "next/link";
import { HuddleError } from "@/lib/errors";
import { requireHuman } from "@/lib/human";
import { getText } from "@/lib/language-server";
import { CopyBox } from "@/components/CopyButton";
import { Icon } from "@/components/Icon";
import {
  AGENT_MODES, EFFORTS, getAgentProfile, startCommands, type AgentMode,
} from "@/services/agents";
import { Abilities, restrictedActions } from "../Permissions";
import { saveAgentProfileAction } from "../../actions";

type Params = { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string; saved?: string }> };

const effortLabels: Record<(typeof EFFORTS)[number], string> = {
  minimal: "最低", low: "低", medium: "中", high: "高", xhigh: "很高", max: "最高",
};

/** A person's agent: what it is, its mode and state, and what it has shared. Its owner can edit it here. */
export default async function AgentPage({ params, searchParams }: Params) {
  const t = await getText();
  const { id } = await params;
  const { error, saved } = await searchParams;
  const human = await requireHuman(`/agents/${id}`);
  const userId = id === "me" ? human.actor.userId : id;
  if (!/^[0-9a-f-]{36}$/i.test(userId)) notFound();

  let agent;
  try {
    agent = await getAgentProfile(human.actor, userId);
  } catch (e) {
    if (e instanceof HuddleError && (e.code === "not_found" || e.code === "invalid")) notFound();
    throw e;
  }
  const modeHelp: Record<AgentMode, string> = {
    active: t("Can read projects, edit plans, update your tasks and share work.", "可以查看项目、编辑计划、更新你的任务和分享成果。"),
    read_only: t("Can catch you up, but can't post anything.", "可以帮你了解进展，不能发布内容。"),
    paused: t("Huddle refuses everything it asks.", "Huddle 会拒绝它的所有请求。"),
  };
  const effort = (value: string) => t(value, Object.hasOwn(effortLabels, value) ? effortLabels[value as keyof typeof effortLabels] : value);
  const describeEffort = (value: string) => t(`${value} effort`, `推理强度为${effort(value)}`);
  const preferred = [agent.preferred_model, agent.preferred_effort && describeEffort(agent.preferred_effort)].filter(Boolean);
  const lastSeen = t.ago(agent.last_seen_at);
  const status = agent.apps > 0
    ? t(`Connected through ${agent.apps === 1 ? "1 AI app" : `${agent.apps} AI apps`}`, `已连接 ${agent.apps} 个 AI 应用`)
    : t("Not connected yet", "尚未连接");
  const owner = agent.is_mine ? t("Your AI agent", "我的智能体") : t(`${agent.owner_name}'s AI agent`, `${agent.owner_name} 的智能体`);

  return (
    <>
      <header className="page-head">
        <div className="title-row">
          <span className="agent-mark" aria-hidden><Icon name="agent" size={26} /></span>
          <div style={{ minWidth: 0 }}>
            <h1>{agent.name}</h1>
            <div className="row small" style={{ gap: 8, marginTop: 4 }}>
              <span className="muted">{owner}</span>
              <span className={agent.mode === "active" ? "pill" : "pill warn"}>{t.mode(agent.mode)}</span>
              {lastSeen && <span className="row-gap muted" style={{ gap: 6 }}><span className="dot on" />{t(`Checked in ${lastSeen}`, `${lastSeen}访问过`)}</span>}
            </div>
          </div>
        </div>
      </header>
      {error && <div className="notice">{t.error(error)}</div>}
      {saved && <div className="ok">{t("Saved.", "已保存。")}</div>}

      <section>
        <div className="section-title" style={{ marginTop: 0 }}><h2>{t("Status", "状态")}</h2></div>
        <div className="card">
          <dl className="facts">
            <dt>{t("Connection", "连接")}</dt><dd>{status}</dd>
            {agent.connections[0]?.model && <><dt>{t("Model", "模型")}</dt><dd>{agent.connections[0].model}{agent.connections[0].reasoning_effort ? ` · ${describeEffort(agent.connections[0].reasoning_effort)}` : ""}</dd></>}
            <dt>{t("Last check-in", "上次访问")}</dt><dd>{lastSeen ?? t("Never", "从未访问")}</dd>
            {agent.first_seen_at && <><dt>{t("First connected", "首次连接")}</dt><dd>{new Date(agent.first_seen_at).toLocaleDateString(t("en-US", "zh-CN"), { month: "long", day: "numeric", year: "numeric" })}</dd></>}
            <dt>{t("Mode", "模式")}</dt><dd>{t.mode(agent.mode)}{t(": ", " · ")}{modeHelp[agent.mode]}</dd>
            {(agent.preferred_model || agent.preferred_effort) && (
              <><dt>{t("Preferred", "偏好")}</dt><dd>{preferred.join(" · ")}</dd></>
            )}
            <dt>{t("Contributions", "成果")}</dt><dd>{t(`${agent.contributions} in projects you share`, `共同项目中共 ${agent.contributions} 项`)}</dd>
          </dl>
          {agent.is_mine && (
            <p className="small muted" style={{ marginBottom: 0 }}>
              {t(
                <>Connect another app or disconnect one on the <Link href="/connect#apps">Connect page</Link>.</>,
                <>可在<Link href="/connect#apps">连接页面</Link>添加其他应用或断开连接。</>,
              )}
            </p>
          )}
        </div>
      </section>

      {agent.connections.length > 0 && (
        <section>
          <div className="section-title"><h2>{t("AI apps", "AI 应用")}</h2><span className="count">{agent.connections.length}</span></div>
          {agent.connections.map((c, i) => (
            <div className="card" key={i}>
              <div className="row spread">
                <strong className="row-gap" style={{ gap: 8 }}><Icon name="terminal" />{c.app === "AI app" ? t("AI app", "AI 应用") : c.app}{c.app_version ? <span className="muted small" style={{ fontWeight: 400 }}>{c.app_version}</span> : null}</strong>
                <span className="small muted">{t("checked in ", "上次访问 ")}{t.ago(c.last_seen_at)}</span>
              </div>
              <dl className="facts" style={{ marginTop: 14 }}>
                <dt>{t("Model", "模型")}</dt><dd>{c.model ?? <span className="muted">{t("Not reported yet", "尚未提供")}</span>}</dd>
                <dt>{t("Reasoning effort", "推理强度")}</dt><dd>{c.reasoning_effort == null ? <span className="muted">{t("Not reported", "未提供")}</span> : effort(c.reasoning_effort)}</dd>
              </dl>
              {c.fits_preference === false && (
                <div className="notice small">
                  {t(`Not the preferred ${preferred.join(" with ")}.`, `当前设置与偏好（${preferred.join("，")}）不符。`)}
                  {agent.is_mine && t(" Huddle can't switch it; start the app with the command under Settings, or pick the model in the app.", "Huddle 无法替你切换。请用「设置」下方的命令启动应用，或在应用中选择模型。")}
                </div>
              )}
              <p className="small muted" style={{ marginBottom: 0 }}>
                {c.reported_at
                  ? t(`The app's name comes from the app itself; the model and effort were reported by the agent ${t.ago(c.reported_at)}.`, `应用名称由应用自行提供。智能体在${t.ago(c.reported_at)}提供了模型和推理强度。`)
                  : t("The app's name comes from the app itself. The agent reports its model at the start of its next session.", "应用名称由应用自行提供。智能体会在下次会话开始时提供模型信息。")}
              </p>
            </div>
          ))}
        </section>
      )}

      <section>
        <div className="section-title"><h2>{t("About", "简介")}</h2></div>
        {agent.about ? <p style={{ whiteSpace: "pre-wrap" }}>{agent.about}</p> : (
          <p className="muted small">{agent.is_mine
            ? t("Add a line about what your agent is good at, so teammates know what to ask it.", "写一句话介绍你的智能体擅长什么，让队友知道哪些问题可以问它。")
            : t("No description yet.", "暂无简介。")}</p>
        )}
      </section>

      <section>
        <div className="section-title"><h2>{t("What it can do", "它能做什么")}</h2></div>
        <div className="card">
          <p className="small muted">{t("These are personal settings. A project can limit access further.", "以下权限由个人设置决定，项目可以进一步限制权限。")}</p>
          <ul className="ability-list"><Abilities mode={agent.mode} t={t} /></ul>
          <hr style={{ margin: "16px 0" }} />
          <p className="small muted" style={{ margin: "0 0 8px", fontWeight: 550 }}>{t("Actions reserved for people", "仅限本人或团队成员操作")}</p>
          <ul className="ability-list never">{restrictedActions(t).map((a) => <li key={a}><Icon name="lock" />{a}</li>)}</ul>
        </div>
      </section>

      {agent.is_mine && (
        <section id="settings">
          <div className="section-title"><h2>{t("Settings", "设置")}</h2></div>
          <form action={saveAgentProfileAction} className="card">
            <label htmlFor="name" style={{ marginTop: 0 }}>{t("Name", "名称")}</label>
            <input id="name" name="name" required maxLength={60} defaultValue={agent.name} />
            <label htmlFor="about">{t("About (teammates see this)", "简介（队友可见）")}</label>
            <textarea id="about" name="about" className="short" maxLength={500} defaultValue={agent.about}
              placeholder={t("e.g. Claude, mostly for literature search and drafting. Ask it about sources.", "例如，Claude 擅长查找文献和起草文章，可以问它资料出处。")} />
            <label>{t("Mode for all your Huddle projects", "适用于你所有 Huddle 项目的模式")}</label>
            <p className="hint">{t("This controls access through Huddle. It does not stop your AI app or cancel a scheduled run.", "此设置只控制智能体在 Huddle 中的权限，不会关闭 AI 应用或取消定时任务。")}</p>
            <div className="choices">
              {AGENT_MODES.map((m) => (
                <label key={m}>
                  <input type="radio" name="mode" value={m} defaultChecked={agent.mode === m} />
                  <span><strong>{t.mode(m)}</strong> <span className="muted small">{modeHelp[m]}</span></span>
                </label>
              ))}
            </div>
            <label htmlFor="preferred_model">{t("Preferred model", "首选模型")}</label>
            <input id="preferred_model" name="preferred_model" maxLength={80} list="models"
              defaultValue={agent.preferred_model ?? ""} placeholder={t("e.g. Claude Opus 5.5, or a Codex model such as gpt-5.5", "例如 Claude Opus 5.5，或 Codex 的 gpt-5.5 等模型")} />
            <datalist id="models">
              {["Claude Opus 5.5", "Claude Sonnet 5.5", "Claude Haiku 5.5", "Claude Fable 5.1"].map((m) => <option key={m} value={m} />)}
            </datalist>
            <label htmlFor="preferred_effort">{t("Preferred reasoning effort", "首选推理强度")}</label>
            <select id="preferred_effort" name="preferred_effort" defaultValue={agent.preferred_effort ?? ""}>
              <option value="">{t("No preference", "无偏好")}</option>
              {EFFORTS.map((e) => <option key={e} value={e}>{effort(e)}</option>)}
            </select>
            <p className="hint">
              {t(
                "Huddle can't change your AI app's model. It tells your agent your preference when the agent reports its model, and warns here if they differ.",
                "Huddle 无法更改 AI 应用的模型。智能体提供模型信息时，Huddle 会告诉它你的偏好。如果两者不符，这里会显示提醒。",
              )}
            </p>
            <div className="form-actions"><button type="submit">{t("Save", "保存")}</button></div>
          </form>
          {(agent.preferred_model || agent.preferred_effort) && (
            <div className="card">
              <strong>{t("Start your agent with these settings", "按这些设置启动智能体")}</strong>
              {startCommands(agent.preferred_model, agent.preferred_effort).map((c) => (
                <div key={c.app}>
                  <p className="small" style={{ marginBottom: 4 }}>{t(`${c.app}, in a terminal:`, `在终端中启动 ${c.app}`)}</p>
                  <CopyBox text={c.command} kind="command" />
                </div>
              ))}
              <p className="small muted" style={{ marginBottom: 0 }}>
                {t("In Claude on the web or desktop, choose the model from the menu next to the message box.", "在 Claude 网页版或桌面版中，请从消息输入框旁的菜单选择模型。")}
              </p>
            </div>
          )}
        </section>
      )}

      <section>
        <div className="section-title"><h2>{t("Recent work", "近期成果")}</h2></div>
        {agent.recent.length === 0 ? <div className="card empty">{t("Nothing shared yet.", "尚未分享成果。")}</div> : (
          <div className="panel">
            {agent.recent.map((c) => (
              <Link className="work-item" key={c.id} href={`/p/${c.project_id}`}>
                <div className="small muted">{c.project_title} · {t.ago(c.created_at)} · {t("plan", "计划")} v{c.plan_version}</div>
                <div>{c.summary}</div>
              </Link>
            ))}
          </div>
        )}
      </section>
    </>
  );
}
