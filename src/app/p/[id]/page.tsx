import { flagTask, shareFinding } from "./checks/actions";
import { cookies } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Avatar, hueFor, initials } from "@/components/Avatar";
import { Dictation } from "@/components/Dictation";
import { Icon } from "@/components/Icon";
import { ConnectPrompt } from "@/components/ConnectPrompt";
import { taskPath, UsePost } from "@/components/UsePost";
import { ForYouPanel } from "@/components/ForYouPanel";
import { JoinedCard } from "@/components/JoinedCard";
import { SeenMarker } from "@/components/SeenMarker";
import { CopyBox } from "@/components/CopyButton";
import { DueBadge, DueFields } from "@/components/Due";
import { LiveRefresh } from "@/components/LiveRefresh";
import { PlanningRetry } from "@/components/PlanningRetry";
import { PlanEditor } from "@/components/PlanEditor";
import { InlinePlan } from "@/components/InlinePlan";
import { Md } from "@/components/Md";
import { env } from "@/lib/env";
import { planSections } from "@/lib/plan-sections";
import { HuddleError } from "@/lib/errors";
import { requireHuman } from "@/lib/human";
import { getText } from "@/lib/language-server";
import { isTimeZone, TZ_COOKIE } from "@/lib/due";
import { appLabel, type AgentMode } from "@/services/agents";
import { forYou, lastVisitFrom, seenCookieName } from "@/services/for-you";
import { listContributions, listConversation } from "@/services/handoff";
import { getProject, memberEmails, projectActivity } from "@/services/projects";
import { taskStates } from "@/services/schemas";
import { MAX_CONTEXT_CHARS, UPLOAD_ACCEPT } from "@/lib/extract";
import {
  addContextAction, answerDecisionAction, confirmPlanAction, createInviteAction, createTaskAction, discardPlanDraftAction,
  removeContextAction, savePreferencesAction, reviewSuggestedTasksAction, setTaskStateAction,
  askAgentToPlanAction, closeDecisionAction, editTaskAction, offerTaskAction, setTaskDueAction, withdrawSuggestionAction,
  addTaskNoteAction, answerTakeoverAction, requestTakeoverAction, removeFileAction, setProjectAgentLimitAction,
} from "../../actions";
import { ShareFile } from "@/components/ShareFile";
import { listFiles } from "@/services/files";
import { NOT_SET_UP, sharingOffMessage, storeKind } from "@/lib/storage";

type Params = { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string; invite?: string; older?: string; saved?: string }> };

export default async function ProjectPage({ params, searchParams }: Params) {
  const t = await getText();
  const { id } = await params;
  const { error, invite, older, saved } = await searchParams;
  const human = await requireHuman(`/p/${id}`);

  let view, marker;
  try {
    // Taken before the reads below, so a change made while the page renders still triggers a refresh.
    marker = await projectActivity(human.actor, id);
    view = await getProject(human.actor, id);
  } catch (e) {
    if (e instanceof HuddleError && (e.code === "not_member" || e.code === "invalid")) notFound();
    throw e;
  }
  // Independent reads run at the same time; only the conversation needs the contributions first.
  const jar = await cookies();
  const seen = lastVisitFrom(jar.get(seenCookieName(id))?.value);
  // Due dates render in the viewer's time zone, remembered from their browser (run 6 F3); the badge corrects itself if it changed.
  const remembered = jar.get(TZ_COOKIE)?.value;
  const zone = isTimeZone(remembered) ? remembered : "UTC";
  const [page, forMe, files] = await Promise.all([
    listContributions(human.actor, id, older && /^[0-9a-f-]{36}$/i.test(older) ? older : undefined),
    forYou(human.actor, id, seen),
    listFiles(human.actor, id),
  ]);
  const filesOn = storeKind() !== null;
  // A misconfigured key says what to fix; plain "not set up" stays short.
  const filesOff = filesOn ? null : sharingOffMessage();
  const contributions = page.items;
  const conversation = await listConversation(human.actor, id, contributions.map((c) => c.id as string));
  const { project, plan, members, tasks, context, plan_drafts: drafts, setting_up: settingUp } = view;
  const me = members.find((m) => m.is_me)!;
  // Short names that tell same-named teammates apart ("Casey (casey.r)"; live check Nov 18, F1).
  const shortOf = (memberId: string | null | undefined) =>
    (members.find((m) => m.id === memberId)?.short_name as string | undefined) ?? t("someone", "某位队友");
  const myAgentSeen = t.ago(me.agent_last_seen);
  const projectLimit = project.agent_limit as AgentMode;
  const myMode = me.effective_agent_mode as AgentMode;
  const canAskAgent = myMode === "active";
  const owner = members.find((m) => m.role === "owner");
  const ownerName = owner?.short_name ?? t("the owner", "项目负责人");
  const agentOf = (name: string) => t(`${name}'s agent`, `${name}的智能体`);
  // Some service responses already combine the author and agent suffix. Keep actual member names intact.
  const agentLabels = new Map<string, string>();
  if (t.zh) {
    for (const { name } of members) agentLabels.set(`${name}'s agent`, agentOf(name));
    for (const { name } of members) agentLabels.delete(name);
  }
  const plannerSeen = members.some((m) => m.effective_agent_mode === "active" && m.agent_last_seen);
  const planningLimit = !canAskAgent && (
    <p className="small" role="status">
      {projectLimit !== "active" && <>
        {t(`Project agent access is ${t.mode(projectLimit).toLowerCase()}. `, `本项目的智能体权限为“${t.mode(projectLimit)}”。`)}
        {me.role === "owner"
          ? t(<>To let agents plan, <a href="#agent-access">allow reading and editing</a>.</>, <>如需智能体制定计划，请<a href="#agent-access">允许读写</a>。</>)
          : t(<>Ask {ownerName} to <a href="#agent-access">allow agents to plan</a>.</>, <>请联系{ownerName}<a href="#agent-access">允许智能体制定计划</a>。</>)}{" "}
      </>}
      {me.agent_mode !== "active" && t(
        <>Your agent is {t.mode(me.agent_mode).toLowerCase()} across all projects.{" "}
          <Link href="/agents/me#settings">Set it to Active</Link> to let it plan.</>,
        <>你的智能体在所有项目中均为“{t.mode(me.agent_mode)}”。如需制定计划，请<Link href="/agents/me#settings">设为可读写</Link>。</>,
      )}
    </p>
  );
  const runPlanner = plannerSeen
    ? t("You or a teammate can open a connected AI app and ask it to plan this project.", "你或队友可以打开已连接的 AI 应用，请它制定项目计划。")
    : t(
      <>No agent with editing access has checked in. <Link href="/connect">Connect an agent</Link> and ask it to plan this project in a chat.</>,
      <>还没有可编辑计划的智能体连接到项目。请先<Link href="/connect">连接智能体</Link>，然后在对话中请它制定项目计划。</>,
    );
  const draft = drafts[0];
  const suggestions = tasks.filter((task) => task.suggestion);
  // A person decides suggestions meant for them or for nobody yet; teammates' wait for those teammates (free-play F1).
  const mySuggestions = suggestions.filter((task) => !task.owner_member_id || task.owner_member_id === me.id);
  const othersSuggestions = suggestions.filter((task) => task.owner_member_id && task.owner_member_id !== me.id);
  // Declined suggestions are settled; the state menu has no "Declined", so they would read as "Proposed".
  const otherTasks = tasks.filter((task) => !task.suggestion && task.state !== "declined");
  const assignedTasks = otherTasks.filter((task) => task.owner_member_id && !["cancelled", "declined"].includes(task.state));
  const myAssignedTasks = assignedTasks.filter((task) => task.owner_member_id === me.id);
  const ownWork = forMe.tasks.filter(task => task.state !== "proposed");
  const myPrefsSet = !!(me.prefers_more_of || me.prefers_less_of || me.preference_notes);
  const openDecisions = view.decisions.filter((d) => d.status === "open");
  // A whole-team question needs you until you've answered it; then it waits on the others (free-play F2).
  const waitsOnMe = (d: (typeof openDecisions)[number]) =>
    d.for_member_id === me.id || (d.for_member_id === null && d.waiting_for.some((w) => w.member_id === me.id));
  const decisionsForMe = openDecisions.filter(waitsOnMe);
  const decisionsForOthers = openDecisions.filter((d) => !waitsOnMe(d));
  const mayClose = (d: (typeof openDecisions)[number]) =>
    d.for_member_id === null && (d.asked_by_member_id === me.id || me.role === "owner");
  // A one-person question: the asker or the person it's for withdraws it when it's no longer needed (run 5 F3).
  const mayWithdraw = (d: (typeof openDecisions)[number]) =>
    d.for_member_id !== null && (d.asked_by_member_id === me.id || d.for_member_id === me.id);
  const audience = (d: (typeof openDecisions)[number]) => {
    if (!d.for_member_ids) return t("the team", "全体成员");
    const invited = members.filter((m) => d.for_member_ids?.includes(m.id)).map((m) => m.short_name);
    return t(d.for_name ?? "some of the team", invited.join("、") || "部分队友");
  };
  const names = (xs: { name: string }[]) => xs.map((x) => x.name).join(t(", ", "、"));
  // Keep withdrawals visible alongside replies. Closing a group question does not decide it.
  const decided = view.decisions.filter((d) => d.status === "answered" || d.status === "withdrawn").slice(0, 5);

  const setupPrompt =
    `Use the Huddle connector for my group project "${project.title}" (project id ${project.id}). ` +
    `Check whats_new first. Read our course requirements with get_project_context and everyone's preferences with get_project. ` +
    `If team_asked_for_a_plan is present, include its planning_ref in the first plan update. ` +
    `Then write our plan with update_plan, and suggest who does what with suggest_tasks, matching each person's preferences. ` +
    `Tell me what you wrote. We’ll check it on the Huddle page.`;
  const clientId = env.googleClientId;
  const drive = clientId
    ? { clientId, projectId: project.id as string, projectTitle: project.title as string, googleBase: env.fakeGoogleBase,
        ...(await memberEmails(human.actor, id)) }
    : undefined;

  const projectPrompt =
    `Use the Huddle connector for my group project "${project.title}" (project id ${project.id}). ` +
    `Call whats_new and get_project, then tell me in a few sentences what changed, what needs me, ` +
    `and any questions waiting for my agent. Answer questions you can answer from recorded decisions and evidence.`;
  type Msg = (typeof conversation)[number];
  const questionsByContribution = new Map<string, Msg[]>();
  const looseQuestions: Msg[] = [];
  for (const m of conversation) {
    if (m.update_id) {
      const list = questionsByContribution.get(m.update_id) ?? [];
      list.push(m);
      questionsByContribution.set(m.update_id, list);
    } else looseQuestions.push(m);
  }

  const wake = view.wake_request;
  const wakeOpen = wake && !wake.done_at;
  const agentPlan = canAskAgent && (
    <div id="agent-plan" className="agent-plan">
      {wakeOpen ? (
        <div className="agent-plan-status">
          <div role="status">
            <strong>{wake.fire_status === "started" ? t("Claude accepted the planning request", "Claude 已接受规划请求") : t("Planning request saved", "已保存规划请求")}</strong>
            <div className="small muted">
              {t(
                `${wake.requested_by_me ? "You asked" : `Requested by ${wake.requested_by_name}`} ${t.ago(wake.created_at)}. `,
                `${wake.requested_by_me ? "你" : wake.requested_by_name}发起了请求（${t.ago(wake.created_at)}）。`,
              )}
              {wake.fire_status === "started" ? (
                <>
                  {t("Huddle can’t tell whether the session is running. ", "Huddle 无法确认会话是否正在运行。")}
                  {wake.session_url && <a href={wake.session_url} target="_blank" rel="noreferrer">{t("Check in Claude", "在 Claude 中查看")}</a>}
                </>
              ) : (
                <>
                  {wake.fire_status === "off" || wake.fire_status === "not_set_up"
                    ? t("Huddle didn’t start a session. ", "Huddle 未启动会话。")
                    : t("Huddle couldn’t confirm a session started. ", "Huddle 无法确认会话是否已启动。")}
                  {wake.requested_by_me && wake.fire_status === "failed" && wake.error && (
                    <><span className="warn-text">{t.error(wake.error)}</span> <Link href="/connect#wake-ups">{t("Fix wake-ups", "修复唤醒设置")}</Link>{t(". ", "。")}</>
                  )}
                  {!view.my_wakeup_set && runPlanner}
                </>
              )}
            </div>
          </div>
          {view.my_wakeup_set && context.length > 0 && (
            <form action={askAgentToPlanAction} className="planning-retry">
              <input type="hidden" name="project_id" value={project.id} />
              {/* Match the project's two-minute duplicate guard. Use server time, independent of the browser clock. */}
              <PlanningRetry key={wake.id} delayMs={wake.created_at.getTime() + 120_000 - Date.now()}
                retry={wake.fire_status === "started" || wake.fire_status === "failed"} />
            </form>
          )}
        </div>
      ) : (
        <form action={askAgentToPlanAction} className="agent-plan-ask">
          <input type="hidden" name="project_id" value={project.id} />
          <div>
            <strong>{t("Let an agent plan from the requirements", "让智能体根据要求制定计划")}</strong>
            <div className="small muted">
              {view.my_wakeup_set
                ? t("Asks Claude to start your scheduled task. Each run uses your Claude credits. ", "请 Claude 启动你的定时任务。每次运行都会消耗你的 Claude 额度。")
                : <>{runPlanner}{" "}</>}
              {settingUp && wake?.done_at ? t(
                `Plan or tasks updated by ${wake.done_by_name ? agentOf(wake.done_by_name) : "an agent"} ${t.ago(wake.done_at)}.`,
                `${wake.done_by_name ? agentOf(wake.done_by_name) : "智能体"}更新了计划或任务（${t.ago(wake.done_at)}）。`,
              ) : t("Agents can save plan edits directly. Use History to undo a change.", "智能体可直接保存计划改动。你可以在历史记录中撤销改动。")}
            </div>
          </div>
          <button type="submit" disabled={context.length === 0} title={context.length === 0 ? t("Add the course requirements first", "请先添加课程要求") : undefined}>
            <Icon name="spark" />{view.my_wakeup_set ? t("Ask my agent now", "立即请我的智能体规划") : t("Ask agents", "请智能体规划")}
          </button>
        </form>
      )}
    </div>
  );

  const contextSection = (
    <section id="context" className="panel">
      <div className="panel-head"><h2><Icon name="file" />{t("Course requirements and context", "课程要求和背景资料")}<span className="count">{context.length || ""}</span></h2></div>
      <div className="panel-body">
        <p className="small muted">
          {t("Share the brief and your instructor’s AI rules with your team. Huddle doesn’t enforce course rules automatically.", "向团队分享项目说明和老师对 AI 使用的规定。Huddle 不会自动执行课程规定。")}
        </p>
        {planningLimit}
      </div>
      {context.map((c) => (
        <div className="context-item" key={c.id}>
          <div className="what">
            <span className="file-icon"><Icon name="file" /></span>
            <div style={{ minWidth: 0 }}>
              <Link href={`/p/${project.id}/context/${c.id}`} prefetch={false}><strong>{c.title}</strong></Link>
              <div className="small muted">
                {c.file_name || t("Pasted text", "粘贴的文本")} · {Number(c.characters).toLocaleString(t("en-US", "zh-CN"))}
                {t(` characters · added ${t.ago(c.created_at)}`, ` 个字符 · ${t.ago(c.created_at)}添加`)}
              </div>
            </div>
          </div>
          <form action={removeContextAction}>
            <input type="hidden" name="project_id" value={project.id} />
            <input type="hidden" name="context_id" value={c.id} />
            <button className="ghost small" type="submit">{t("Remove", "移除")}</button>
          </form>
        </div>
      ))}
      <div className="panel-body divider">
        <details>
          <summary>{t("Add requirements or context", "添加要求或背景资料")}</summary>
          <form action={addContextAction}>
            <input type="hidden" name="project_id" value={project.id} />
            <label htmlFor="c-file">{t("Upload a file (PDF or text, up to 4 MB)", "上传文件（PDF 或文本，最大 4 MB）")}</label>
            <input id="c-file" name="file" type="file" accept={UPLOAD_ACCEPT} />
            <div className="row spread"><label htmlFor="c-content">{t("Or paste text", "或粘贴文本")}</label><Dictation targetId="c-content" /></div>
            <textarea id="c-content" name="content" className="short" maxLength={MAX_CONTEXT_CHARS} style={{ minHeight: 120 }}
              placeholder={t("e.g. the assignment page from Canvas, or notes from the first meeting", "例如，Canvas 上的作业要求或第一次小组会议的记录")} />
            <label htmlFor="c-title">{t("Title (required for pasted text)", "标题（粘贴文本时必填）")}</label>
            <input id="c-title" name="title" maxLength={200} placeholder={t("e.g. Final project brief", "例如，期末项目说明")} />
            <p className="hint">{t("Teammates and agents with access can read the saved text. Only share what your course allows.", "队友和有权限的智能体可以阅读保存的内容。请只分享课程允许共享的资料。")}</p>
            <div className="form-actions">
              <button type="submit" name="planning" value="skip">{t("Save only", "仅保存")}</button>
              {canAskAgent && <button className="secondary" type="submit" name="planning" value="ask">{t("Save and ask agents to plan", "保存并请智能体规划")}</button>}
            </div>
            {canAskAgent && <p className="hint">{t("Asking agents saves a request to edit the plan and suggest tasks. ", "Huddle 会保存请求，请智能体编辑计划并提出任务建议。")}
              {view.my_wakeup_set
                ? t("Your scheduled task may run now and use your Claude credits.", "你的定时任务可能会立即运行并消耗你的 Claude 额度。")
                : <>{t("A connected agent needs to run.", "请求会在已连接的智能体运行时处理。")}{!plannerSeen && <> <Link href="/connect">{t("How to connect", "如何连接")}</Link></>}</>}
            </p>}
          </form>
        </details>
      </div>
      {canAskAgent && settingUp && (context.length > 0 || wakeOpen) && (
        <div className="panel-body divider">
          {agentPlan}
          <details className="small">
            <summary>{t("Copy a planning prompt for your agent", "复制给智能体的规划提示词")}</summary>
            <CopyBox text={setupPrompt} title={t("Prompt for your AI app", "给 AI 应用的提示词")} />
          </details>
        </div>
      )}
    </section>
  );

  return (
    <div className="wide">
      <header className="project-header">
        <div className="title-row">
          <span className="tile lg" style={{ "--hue": hueFor(project.title) } as React.CSSProperties} aria-hidden>{initials(project.title).slice(0, 1)}</span>
          <div className="project-name">
            <h1>{project.title}</h1>
            <div className="meta">
              <a href="#team">{members.length} {t(members.length === 1 ? "member" : "members", "名成员")}</a>
              <span>{t("Plan", "计划")} v{plan.version}</span>
              {projectLimit === "active" && !canAskAgent
                ? <a href="#connect" className="pill warn">{t("Your agent", "我的智能体")} · {t.mode(myMode)}</a>
                : <a href="#agent-access" className={canAskAgent ? undefined : "pill warn"}>
                    {canAskAgent ? t("Agent access", "智能体权限") : t("Agents · ", "智能体 · ") + t.mode(projectLimit)}
                  </a>}
              {decisionsForMe.length > 0 && <a href="#needs-you" className="pill warn">{decisionsForMe.length} {t(decisionsForMe.length === 1 ? "decision needs you" : "decisions need you", "项待确认")}</a>}
            </div>
          </div>
          <a className="button invite-jump" href="#team"><Icon name="users" />{t("Invite", "邀请")}</a>
        </div>
      </header>
      <nav className="project-nav" aria-label={t("Project sections", "项目导航")}>
        <a href="#plan">{t("Plan", "计划")}</a>
        <a href="#tasks">{t("Tasks", "任务")}</a>
        <a href="#work">{t("Contributions", "成果")}{page.total > 0 && <span className="count">{page.total}</span>}</a>
        <a href="#context">{t("Brief", "项目说明")}</a>
        <a href="#files">{t("Files", "文件")}</a>
      </nav>
      {error && <div className="notice">{t.error(error)}</div>}
      <LiveRefresh projectId={project.id} marker={marker} />
      <SeenMarker projectId={project.id} />

      <div className="project-layout">
        <div className="main-col">
          {(openDecisions.length > 0 || decided.length > 0) && (
            <section id="needs-you" className={decisionsForMe.length ? "panel needs-you" : "panel"}>
              <div className="panel-head">
                <h2>{decisionsForMe.length ? t("Needs you", "待确认") : t("Decisions", "决策")}<span className="count">{decisionsForMe.length || ""}</span></h2>
                <span className="small muted">{t("Agents ask here when a person should decide", "需要你们做决定时，智能体会在这里提问")}</span>
              </div>
              {decisionsForMe.map((d) => (
                <form action={answerDecisionAction} className="decision" key={d.id}>
                  <input type="hidden" name="project_id" value={project.id} />
                  <input type="hidden" name="decision_id" value={d.id} />
                  <div className="small muted">
                    {agentOf(d.asked_by)}{t(" asks ", "询问")}{d.for_member_id ? t("you", "你") : audience(d)} · {t.ago(d.created_at)}
                    {d.task_title ? ` · ${d.task_title}` : ""}
                  </div>
                  <p className="question">{d.question}</p>
                  {d.context && <p className="context small muted">{d.context}</p>}
                  {d.contribution_id && (contributions.some((c) => c.id === d.contribution_id)
                    ? <p className="small" style={{ margin: "4px 0 0" }}><a href={`#c-${d.contribution_id}`}>{t("Read the contribution this is about", "查看相关成果")}</a></p>
                    : <p className="small muted" style={{ margin: "4px 0 0" }}>{t("About an earlier contribution, further down the timeline.", "这个问题与下方时间线中较早的成果有关。")}</p>)}
                  {d.options.length > 0 && (
                    <div className="choices">
                      {d.options.map((o, i) => (
                        <label className="choice small" key={i}><input type="radio" name="choice" value={o} />{o}</label>
                      ))}
                    </div>
                  )}
                  <div className="answer-row">
                    {/* A choice and a note are saved together as "choice — note", within the answer's 2,000 characters. */}
                    <input name="answer" maxLength={2000 - (d.options.length ? Math.max(...d.options.map((o) => o.length)) + 3 : 0)}
                      aria-label={d.options.length ? t("A note with your choice, or your own answer", "为所选答案补充说明，或自行回答") : t("Your answer", "你的回答")}
                      placeholder={d.options.length ? t("Add a note to your choice, or write your own answer", "为所选答案补充说明，或写下自己的答案") : t("Your answer", "你的回答")} />
                    <button type="submit">{t("Answer", "回答")}</button>
                  </div>
                  {!d.for_member_id && (
                    <p className="small muted" style={{ margin: "6px 0 0" }}>
                      {t(
                        <>{d.for_member_ids ? `${d.for_name} each answer.` : "Everyone on the team answers."} Replies close once everyone responds.
                          {d.answers.length > 0 && <> Answered: {names(d.answers)}.</>} Waiting for: {names(d.waiting_for)}.</>,
                        <>{audience(d)}需分别回答，全部回复后自动关闭。
                          {d.answers.length > 0 && <>已回复：{names(d.answers)}。</>}等待回复：{names(d.waiting_for)}。</>,
                      )}
                    </p>
                  )}
                  {mayClose(d) && d.answers.length > 0 && (
                    <button className="ghost small" type="submit" formAction={closeDecisionAction} formNoValidate>{t("Close with the answers so far", "保留已有回复并关闭")}</button>
                  )}
                  {mayWithdraw(d) && (
                    <div className="withdraw-row">
                      <button className="secondary small" type="submit" formAction={closeDecisionAction} formNoValidate>{t("No longer needed", "不再需要答复")}</button>
                      <span className="small muted">{t("Takes it off Needs you. What you typed in the box above is sent as the reason.", "此问题将从“待确认”中移除。上方输入框中的内容将作为原因发送。")}</span>
                    </div>
                  )}
                </form>
              ))}
              {decisionsForOthers.length > 0 && (
                <div className="panel-body" style={decisionsForMe.length ? { borderTop: "1px solid var(--line)" } : undefined}>
                  <p className="small muted" style={{ margin: "0 0 6px" }}>{t("Waiting on teammates", "等队友回复")}</p>
                  {decisionsForOthers.map((d) => d.for_member_id ? (
                    <div className="small" key={d.id} style={{ margin: "4px 0" }}>
                      <strong>{d.for_name}</strong>{t(": ", "：")}{d.question} <span className="muted">· {t("from ", "来自")}{agentOf(d.asked_by)}{t(", ", " · ")}{t.ago(d.created_at)}</span>
                      {mayWithdraw(d) && (
                        <form action={closeDecisionAction} style={{ display: "inline", marginLeft: 8 }}>
                          <input type="hidden" name="project_id" value={project.id} />
                          <input type="hidden" name="decision_id" value={d.id} />
                          <input name="reason" maxLength={500} placeholder={t("Why (optional)", "原因（选填）")} aria-label={t("Why it's no longer needed", "不再需要回复的原因")} />
                          <button className="ghost small" type="submit">{t("Withdraw", "撤回")}</button>
                        </form>
                      )}
                    </div>
                  ) : (
                    <div className="small team-progress" key={d.id} style={{ margin: "6px 0" }}>
                      <strong>{d.for_member_ids ? audience(d) : t("Team", "团队")}</strong>{t(": ", "：")}{d.question} <span className="muted">· {t("from ", "来自")}{agentOf(d.asked_by)}{t(", ", " · ")}{t.ago(d.created_at)}</span>
                      <ul>
                        {d.answers.map((a) => <li key={a.member_id}>{a.name}{t(": ", "：")}{a.answer}</li>)}
                      </ul>
                      <span className="muted">{t(`Waiting for ${names(d.waiting_for)}.`, `等待${names(d.waiting_for)}回复。`)}</span>
                      {mayClose(d) && (
                        <form action={closeDecisionAction} style={{ display: "inline", marginLeft: 8 }}>
                          <input type="hidden" name="project_id" value={project.id} />
                          <input type="hidden" name="decision_id" value={d.id} />
                          <button className="ghost small" type="submit">{t("Close with these answers", "保留这些回复并关闭")}</button>
                        </form>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {decided.length > 0 && (
                <div className="panel-body" style={openDecisions.length ? { borderTop: "1px solid var(--line)" } : undefined}>
                  <details open={openDecisions.length === 0 || decided.some(d => d.replies_differ)}>
                    <summary>{t("Recent replies", "最近的回复")}</summary>
                    {decided.map((d) => (
                      <div className="decided small" key={d.id}>
                        <div>{d.question}</div>
                        {d.replies_differ && (
                          <p className="reply-check">
                            {t(
                              <><strong>Replies differ.</strong> If you need one answer, check with your team and record the choice in the <a href="#plan">plan</a>.</>,
                              <><strong>回复不一致。</strong>如需统一意见，请与团队确认后将决定写入<a href="#plan">计划</a>。</>,
                            )}
                          </p>
                        )}
                        {d.status === "withdrawn"
                          ? <div><span className="answer">{d.for_member_id ? t("Withdrawn", "已撤回") : t("Closed without answers", "已关闭，无人回复")}{d.close_reason ? `${t(": ", "：")}${d.close_reason}` : ""}</span> <span className="muted">· {d.answered_by ? `${d.answered_by}${t(", ", " · ")}` : ""}{t.ago(d.answered_at)}</span></div>
                          : d.for_member_id === null && d.answers.length > 0
                          ? <ul className="team-answers">{d.answers.map((a) => (
                              <li key={a.member_id}><span className="answer">→ {a.answer}</span> <span className="muted">· {a.name}</span></li>
                            ))}<li className="muted">{t.ago(d.answered_at)}</li></ul>
                          : <div><span className="answer">→ {d.answer}</span> <span className="muted">· {d.answered_by}{t(", ", " · ")}{t.ago(d.answered_at)}</span></div>}
                      </div>
                    ))}
                  </details>
                </div>
              )}
            </section>
          )}
          {forMe.joinedLate && !settingUp && (
            <JoinedCard canAskAgent={canAskAgent} project={{ id: project.id, title: project.title }} planBody={plan.body_md}
              members={members.map((m) => ({ id: m.id, name: m.name, is_me: m.is_me }))}
              tasks={tasks.map((task) => ({ title: task.title, state: task.state, owner_member_id: task.owner_member_id }))} />
          )}
          <ForYouPanel canAskAgent={canAskAgent} data={forMe} projectId={project.id} agentLabels={agentLabels} />
          {settingUp && (
            <section id="setup" aria-labelledby="setup-heading">
              <h2 id="setup-heading">{members.length === 1 ? t("Get your group started", "开始小组项目") : t("Make a plan together", "一起制定计划")}</h2>
              <p>
                {t(
                  <>{context.length === 0 ? <a href="#context">Add the brief and AI rules</a> : <a href="#context">Read the assignment brief</a>}, then{" "}
                    <a href="#plan">write a goal</a> and <a href="#tasks">split up the tasks</a>.
                    {!myPrefsSet && <> You can also <a href="#preferences">share what you’d like to do</a>.</>}</>,
                  <>先<a href="#context">{context.length === 0 ? "添加项目说明和 AI 使用规定" : "阅读项目说明"}</a>，再<a href="#plan">写下目标</a>，<a href="#tasks">分配任务</a>。
                    {!myPrefsSet && <>你也可以<a href="#preferences">告诉队友你想做什么</a>。</>}</>,
                )}
              </p>
              <img className="flight" src="/flight.svg" alt="" />
            </section>
          )}

          <InlinePlan key={project.id} projectId={project.id} version={plan.version} body={plan.body_md}
            changeSummary={plan.change_summary} drive={drive} template={settingUp && !draft}
            draft={draft && (
              <div className="panel-body" style={{ borderBottom: "1px solid var(--line)" }}>
                <form action={confirmPlanAction} className="card draft" style={{ margin: 0 }}>
                  <input type="hidden" name="project_id" value={project.id} />
                  <input type="hidden" name="draft" value={draft.version} />
                  <div className="draft-head">
                    <strong><Icon name="spark" />{t("Draft by ", "草稿 · ")}{draft.authored_via === "agent" ? agentOf(draft.author) : draft.author}</strong>
                    <span className="muted">{t.ago(draft.created_at)}{draft.change_summary ? ` · ${draft.change_summary}` : ""}</span>
                  </div>
                  <p className="small muted">{t("Edit anything, then confirm. It isn't the team's plan until a person confirms it.", "可先编辑再确认。只有团队成员确认后，草稿才会成为团队计划。")}</p>
                  <div className="editor-frame">
                    <PlanEditor key={`draft-${draft.version}`} name="body" initial={draft.body_md} maxLength={50000} projectId={project.id} drive={drive} />
                  </div>
                  <label htmlFor="d-summary">{t("What changed, in one line (optional)", "用一句话说明改动（选填）")}</label>
                  <input id="d-summary" name="summary" maxLength={300} placeholder={t(`Confirmed draft v${draft.version}`, `已确认草稿 v${draft.version}`)} />
                  <div className="form-actions">
                    <button type="submit">{settingUp ? t("Confirm and start working", "确认并开始协作") : t("Confirm as the new plan", "确认为新计划")}</button>
                    <button className="secondary" type="submit" formAction={discardPlanDraftAction} formNoValidate>{t("Discard draft", "丢弃草稿")}</button>
                  </div>
                  {drafts.length > 1 && <p className="small muted">{t(
                    `${drafts.length - 1} older ${drafts.length === 2 ? "draft is" : "drafts are"} waiting too; confirm or discard this one to see the next.`,
                    `还有 ${drafts.length - 1} 份较早的草稿。确认或丢弃这份草稿后即可查看下一份。`,
                  )}</p>}
                </form>
                <p className="small muted" style={{ marginBottom: 0 }}>{t(`Current plan (v${plan.version}):`, `当前计划（v${plan.version}）`)}</p>
              </div>
            )}>
            {(() => {
              // Long plans show their headings first; open a section to read it (free-play F12).
              const { intro, sections } = planSections(plan.body_md);
              if (plan.body_md.length < 1500 || sections.length < 2) return <Md embeds>{plan.body_md}</Md>;
              return (
                <>
                  {intro && <Md embeds>{intro}</Md>}
                  {sections.map((sec, i) => (
                    <details key={i} className="plan-section">
                      <summary>{sec.heading}</summary>
                      {sec.body ? <Md embeds>{sec.body}</Md> : <p className="muted small">{t("Empty.", "暂无内容。")}</p>}
                    </details>
                  ))}
                </>
              );
            })()}
          </InlinePlan>

          <section id="tasks" className="panel">
            <div className="panel-head">
              <h2><Icon name="tasks" />{t("Who's doing what", "任务分工")}<span className="count">{otherTasks.length || ""}</span></h2>
            </div>
            {/* Live check Nov 18: "Ask agents" sat at the top even with a plan and tasks, inviting a redo by accident. */}
            {!settingUp && !canAskAgent && <div className="panel-body divider">{planningLimit}</div>}
            {!settingUp && canAskAgent && (wakeOpen || (context.length > 0 && plan.version <= 1 && otherTasks.length === 0)
              ? <div className="panel-body" style={{ borderBottom: "1px solid var(--line)" }}>{agentPlan}</div>
              : (
                <div className="panel-body" style={{ borderBottom: "1px solid var(--line)" }}>
                  {wake?.done_at && <p className="hint" role="status">
                    {t(
                      <>{wake.done_by_name ? `${wake.done_by_name}’s agent` : "An agent"} replied to the planning request {t.ago(wake.done_at)}.
                        {" "}<a href="#plan">Review the plan</a> and tasks.</>,
                      <>{wake.done_by_name ? agentOf(wake.done_by_name) : "智能体"}回复了规划请求（{t.ago(wake.done_at)}）。请<a href="#plan">查看计划</a>和任务。</>,
                    )}
                  </p>}
                  <details className="small redo-plan">
                    <summary>{t("Ask an agent to plan again", "请智能体重新规划")}</summary>
                    {context.length ? (
                      <>
                        <p className="hint">{t("An agent can rewrite the plan and suggest new tasks from your requirements. Use History to restore a previous plan.", "智能体可以根据要求重写计划并提出新任务。你可以在历史记录中恢复之前的计划。")}</p>
                        {agentPlan}
                      </>
                    ) : <a href="#context">{t("Add the course requirements first", "请先添加课程要求")}</a>}
                  </details>
                </div>
              ))}
            {mySuggestions.length > 0 && (
              <div className="panel-body" style={{ borderBottom: "1px solid var(--line)" }}>
                <form action={reviewSuggestedTasksAction} className="card draft" style={{ margin: 0 }}>
                  <input type="hidden" name="project_id" value={project.id} />
                  <div className="draft-head"><strong><Icon name="spark" />{mySuggestions.some((task) => !task.owner_member_id)
                    ? t("Suggested for you or anyone", "给你或其他队友的任务建议")
                    : t("Suggested for you", "给你的任务建议")}</strong></div>
                  <p className="small muted" style={{ marginTop: 4 }}>
                    {t(
                      "Choose Accept or Decline for each task, and edit anything first. Nothing changes for tasks you leave on Decide later. Giving a task to a teammate sends it to them as a suggestion.",
                      "可以先编辑任务，再逐项选择接受或拒绝。选择“稍后决定”的任务会保持原样。指定队友为负责人时，对方会收到任务建议。",
                    )}
                  </p>
                  {mySuggestions.map((task) => (
                    <fieldset key={task.id} className="suggestion">
                      <input type="hidden" name="task_id" value={task.id} />
                      <div className="suggestion-choice" role="radiogroup" aria-label={t(`Accept or decline ${task.title}`, `接受或拒绝任务“${task.title}”`)}>
                        <label><input type="radio" name={`choice:${task.id}`} value="accept" />{t("Accept", "接受")}</label>
                        <label><input type="radio" name={`choice:${task.id}`} value="decline" />{t("Decline", "拒绝")}</label>
                        <label><input type="radio" name={`choice:${task.id}`} value="later" defaultChecked />{t("Decide later", "稍后决定")}</label>
                        <span className="muted small">{t("from ", "来自")}{agentOf(task.created_by)}{task.owner_member_id ? "" : t(" · not assigned yet", " · 尚未分配")}</span>
                      </div>
                      <input name={`title:${task.id}`} defaultValue={task.title} maxLength={200} aria-label={t("Task", "任务")} />
                      <div className="row" style={{ marginTop: 6 }}>
                        <label className="small muted" htmlFor={`owner-${task.id}`} style={{ margin: 0 }}>{t("Who owns it", "负责人")}</label>
                        <select id={`owner-${task.id}`} name={`owner:${task.id}`} defaultValue={task.owner_member_id ?? me.id}>
                          <option value="">{t("Unassigned", "未分配")}</option>
                          {members.map((m) => <option key={m.id} value={m.id}>{m.is_me ? `${m.name}${t(" (you)", "（你）")}` : m.name}</option>)}
                        </select>
                      </div>
                      <textarea name={`description:${task.id}`} defaultValue={task.description_md} maxLength={20000}
                        rows={Math.min(8, Math.max(2, Math.ceil((task.description_md?.length ?? 0) / 90)))}
                        aria-label={t("Details", "详情")} placeholder={t("Details (optional)", "详情（选填）")} style={{ marginTop: 6 }} />
                    </fieldset>
                  ))}
                  <div className="form-actions"><button type="submit">{t("Save my choices", "保存选择")}</button></div>
                </form>
              </div>
            )}
            {othersSuggestions.length > 0 && (
              <div className="panel-body" style={{ borderBottom: "1px solid var(--line)" }}>
                <p className="small muted" style={{ margin: "0 0 6px" }}>{t("Suggested for teammates · only they can accept or decline these", "给队友的任务建议 · 只有对应的队友可以接受或拒绝")}</p>
                {othersSuggestions.map((task) => (
                  <div className="suggestion-waiting small" key={task.id}>
                    <div><strong>{task.title}</strong> <span className="pill quiet">{t(`waiting for ${task.owner_name}`, `等待${task.owner_name}确认`)}</span>
                      <span className="muted"> · {t("from ", "来自")}{agentOf(task.created_by)}</span>
                      {task.created_by_member === me.id && (
                        <form action={withdrawSuggestionAction} style={{ display: "inline", marginLeft: 8 }}>
                          <input type="hidden" name="project_id" value={project.id} />
                          <input type="hidden" name="task_id" value={task.id} />
                          <button className="ghost small" type="submit">{t("Withdraw", "撤回")}</button>
                        </form>
                      )}</div>
                    {task.description_md && <details className="task-details"><summary>{t("Details", "详情")}</summary><Md>{task.description_md}</Md></details>}
                  </div>
                ))}
              </div>
            )}
            {otherTasks.length === 0 && suggestions.length === 0 && <div className="panel-body empty">{canAskAgent
              ? t("No tasks yet. Add one below, or let an agent propose them.", "还没有任务。可以在下方添加，也可以请智能体提出建议。")
              : t("No tasks yet. Add one below.", "还没有任务。可以在下方添加。")}</div>}
            {(() => {
              // Your own tasks and unassigned ones first; teammates' behind a toggle (free-play F12).
              const row = (task: (typeof otherTasks)[number]) => (
              <div className="task" key={task.id} id={`task-${task.id}`}>
                <div className="what">
                  {task.owner_name ? <Avatar name={task.owner_name} size="sm" /> : <span className="unassigned" aria-hidden />}
                  <div>
                    <strong>{task.owner_member_id === me.id && !["done", "cancelled", "proposed"].includes(task.state)
                      ? <Link href={taskPath(id, task.id)} prefetch={false}>{task.title}</Link>
                      : task.title}</strong>
                    <div className="small muted">
                      {task.owner_name ?? t("Unassigned", "未分配")} · {t("plan", "计划")} v{task.plan_version}
                      {task.due_at && <> · <DueBadge at={new Date(task.due_at).toISOString()} zone={zone} /></>}
                      {task.offered_to_name && <> · <span className="pill warn">{t(`handed to ${shortOf(task.offered_to)}, waiting for them`, `等待${shortOf(task.offered_to)}接手`)}</span></>}
                      {task.offered_to_anyone && <> · <span className="pill warn">{t(`up for grabs: ${shortOf(task.offered_by)} offers it to anyone`, `${shortOf(task.offered_by)}已开放任务，任何队友都可接手`)}</span></>}
                      {task.takeover_by_name && <> · <span className="pill warn">{task.takeover_by === me.id
                        ? t("you asked to take it over", "你已申请接手")
                        : t(`${shortOf(task.takeover_by)} asks to take it over`, `${shortOf(task.takeover_by)}申请接手`)}</span></>}
                      {saved === task.id && <> · <span className="pill ok" role="status">{t("Saved", "已保存")}</span></>}
                    </div>
                    {task.notes.length > 0 && (
                      <ul className="task-notes small">
                        {task.notes.map((n) => <li key={n.id}>
                          <strong>{t(`Note from ${n.by}:`, `${agentLabels.get(n.by) ?? n.by}的备注：`)}</strong> {n.note} <span className="muted">· {t.ago(n.created_at)}</span>
                          {n.source_contribution_id && <> · <Link href={`/p/${id}/checks/${n.id}`}>{n.reviewed_at ? t("Reviewed", "已核对") : t("Review evidence", "核对依据")}</Link></>}
                        </li>)}
                      </ul>
                    )}
                    {task.takeover_by && task.owner_member_id === me.id && (
                      // Run 6 F2: a teammate asks to take the task over; it stays yours until you say yes.
                      <form action={answerTakeoverAction} className="row task-tool takeover-ask">
                        <input type="hidden" name="project_id" value={project.id} />
                        <input type="hidden" name="task_id" value={task.id} />
                        <span className="small"><strong>{task.takeover_by_name}</strong>{t(" asks to take this over", "申请接手")}{task.takeover_note ? `${t(": ", "：")}${task.takeover_note}` : t(".", "。")}</span>
                        <button className="small" type="submit" name="choice" value="accept">{t(`Let ${shortOf(task.takeover_by)} take it`, `交给${shortOf(task.takeover_by)}`)}</button>
                        <button className="ghost small" type="submit" name="choice" value="decline">{t("Keep it", "继续负责")}</button>
                      </form>
                    )}
                    {task.description_md && <details className="task-details small"><summary>{t("Details", "详情")}</summary><Md>{task.description_md}</Md></details>}
                    {task.owner_member_id && task.owner_member_id !== me.id && (
                      <details className="task-details small" open={saved === task.id}>
                        <summary>{t("Add a note or take it over", "添加备注或接手任务")}</summary>
                        {/* Run 6 F4: only the owner changes the task; anyone can tell them what changed. */}
                        <form action={addTaskNoteAction} className="row task-tool">
                          <input type="hidden" name="project_id" value={project.id} />
                          <input type="hidden" name="task_id" value={task.id} />
                          <input name="note" required maxLength={500} aria-label={t(`Note for ${task.owner_name}`, `给${task.owner_name}的备注`)}
                            placeholder={t("e.g. Instructor, Tue: the cleaning log is no longer required", "例如，老师周二说不再需要提交数据清洗记录")} />
                          <button className="ghost small" type="submit">{t("Add note", "添加备注")}</button>
                        </form>
                        {!["done", "cancelled"].includes(task.state) && (task.takeover_by === me.id ? (
                          <form action={requestTakeoverAction} className="row task-tool">
                            <input type="hidden" name="project_id" value={project.id} />
                            <input type="hidden" name="task_id" value={task.id} />
                            <input type="hidden" name="cancel" value="1" />
                            <span>{t(`You asked to take this over; waiting for ${shortOf(task.owner_member_id)}.`, `你已申请接手，正在等${shortOf(task.owner_member_id)}确认。`)}</span>
                            <button className="ghost small" type="submit">{t("Take back", "撤回")}</button>
                          </form>
                        ) : (
                          <form action={requestTakeoverAction} className="row task-tool">
                            <input type="hidden" name="project_id" value={project.id} />
                            <input type="hidden" name="task_id" value={task.id} />
                            {!task.offered_to_anyone && task.offered_to !== me.id && (
                              <input name="note" maxLength={500} placeholder={t("Why (optional)", "原因（选填）")} aria-label={t("Why you'd take it over", "你想接手的原因")} />
                            )}
                            <button className="ghost small" type="submit">{task.offered_to_anyone || task.offered_to === me.id ? t("Take it", "接手") : t("Ask to take this over", "申请接手")}</button>
                          </form>
                        ))}
                        <p className="hint" style={{ margin: 0 }}>{t(
                          `The note shows here and in ${shortOf(task.owner_member_id)}'s For you. A task changes hands only when ${shortOf(task.owner_member_id)} says yes.`,
                          `备注会显示在这里和${shortOf(task.owner_member_id)}的“给你的提醒”中。只有对方同意后，任务才会转交。`,
                        )}</p>
                      </details>
                    )}
                    {(!task.owner_member_id || task.owner_member_id === me.id) && (
                      <details className="task-details small" open={saved === task.id}>
                        <summary>{t("Edit, due date or hand to someone", "编辑任务、设置截止日期或转交")}</summary>
                        {/* Run 5 F5: task text went stale (old deadlines, a dropped deliverable) with no way to fix it. */}
                        <form action={editTaskAction} className="task-tool">
                          <input type="hidden" name="project_id" value={project.id} />
                          <input type="hidden" name="task_id" value={task.id} />
                          <input name="title" defaultValue={task.title} maxLength={200} required aria-label={t("Task title", "任务标题")} />
                          <textarea name="description" defaultValue={task.description_md} maxLength={20000} aria-label={t("Task details", "任务详情")}
                            rows={Math.min(8, Math.max(2, Math.ceil((task.description_md?.length ?? 0) / 90)))} placeholder={t("Details (optional)", "详情（选填）")} />
                          <button className="ghost small" type="submit">{t("Save text", "保存内容")}</button>
                        </form>
                        <form action={setTaskDueAction} className="row task-tool">
                          <input type="hidden" name="project_id" value={project.id} />
                          <input type="hidden" name="task_id" value={task.id} />
                          <DueFields id={task.id} at={task.due_at ? new Date(task.due_at).toISOString() : null} zone={zone} />
                          <button className="ghost small" type="submit">{t("Save date", "保存日期")}</button>
                        </form>
                        <form action={addTaskNoteAction} className="row task-tool">
                          <input type="hidden" name="project_id" value={project.id} />
                          <input type="hidden" name="task_id" value={task.id} />
                          <input name="note" required maxLength={500} aria-label={t("Note on this task", "任务备注")} placeholder={t("Add a note (optional)", "添加备注（选填）")} />
                          <button className="ghost small" type="submit">{t("Add note", "添加备注")}</button>
                        </form>
                        {task.offered_to || task.offered_to_anyone ? (
                          <form action={offerTaskAction} className="row task-tool">
                            <input type="hidden" name="project_id" value={project.id} />
                            <input type="hidden" name="task_id" value={task.id} />
                            <span>{task.offered_to ? t(`Waiting for ${task.offered_to_name} to accept.`, `等待${task.offered_to_name}接手。`) : t("Offered to anyone in the team.", "任何队友都可以接手。")}</span>
                            <button className="ghost small" type="submit">{t("Take back", "撤回")}</button>
                          </form>
                        ) : !["done", "cancelled"].includes(task.state) && (
                          <form action={offerTaskAction} className="row task-tool">
                            <input type="hidden" name="project_id" value={project.id} />
                            <input type="hidden" name="task_id" value={task.id} />
                            <label htmlFor={`to-${task.id}`}>{t("Hand to", "转交给")}</label>
                            <select id={`to-${task.id}`} name="to" required defaultValue="">
                              <option value="" disabled>{t("Choose a teammate", "选择队友")}</option>
                              <option value="anyone">{t("Anyone in the team (first to accept)", "任意队友（先接受者接手）")}</option>
                              {members.filter((m) => m.id !== task.owner_member_id && !(task.owner_member_id === null && m.is_me))
                                .map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                            </select>
                            <input name="note" maxLength={500} placeholder={t("Why (optional)", "原因（选填）")} aria-label={t("Note for them", "给队友的备注")} />
                            <button className="ghost small" type="submit">{t("Hand over", "转交")}</button>
                          </form>
                        )}
                        <p className="hint" style={{ margin: 0 }}>{t("It stays yours until someone accepts.", "有人接手前，这项任务仍由你负责。")}</p>
                      </details>
                    )}
                  </div>
                </div>
                {!task.owner_member_id || task.owner_member_id === me.id ? (
                  // Keyed by state too: after a live refresh an uncontrolled select keeps its old
                  // value, so Update would send the state from before an agent changed it (free play run 4).
                  <form action={setTaskStateAction} key={`${task.id}:${task.state}`}>
                    <input type="hidden" name="project_id" value={project.id} />
                    <input type="hidden" name="task_id" value={task.id} />
                    <select name="state" defaultValue={task.state} data-state={task.state} aria-label={t("Task state", "任务状态")}>
                      {taskStates.map((s) => <option key={s} value={s}>{t.taskState(s)}</option>)}
                    </select>
                    <button className="ghost small" type="submit">{t("Update", "更新")}</button>
                  </form>
                ) : (
                  // Only the owner moves their task (free-play F1); teammates see where it stands.
                  <div className="task-state-readonly">
                    <span className="pill quiet" data-state={task.state} title={t(`Only ${task.owner_name} changes this task`, `只有${task.owner_name}可以修改这项任务`)}>
                      {task.state === "proposed" ? t(`Waiting for ${shortOf(task.owner_member_id)}`, `等待${shortOf(task.owner_member_id)}确认`) : t.taskState(task.state)}
                    </span>
                    {task.state === "proposed" && task.created_by_member === me.id && (
                      <form action={withdrawSuggestionAction} style={{ display: "inline" }}>
                        <input type="hidden" name="project_id" value={project.id} />
                        <input type="hidden" name="task_id" value={task.id} />
                        <button className="ghost small" type="submit">{t("Withdraw", "撤回")}</button>
                      </form>
                    )}
                  </div>
                )}
              </div>
              );
              const mine = otherTasks.filter((task) => !task.owner_member_id || task.owner_member_id === me.id);
              const theirs = otherTasks.filter((task) => task.owner_member_id && task.owner_member_id !== me.id);
              if (!mine.length || !theirs.length) return otherTasks.map(row);
              return (
                <>
                  {mine.map(row)}
                  <details className="others-tasks">
                    <summary>{t(`Teammates' tasks (${theirs.length})`, `队友的任务（${theirs.length}）`)}</summary>
                    {theirs.map(row)}
                  </details>
                </>
              );
            })()}
            <div className="panel-body divider">
              <details>
                <summary>{t("Add a task", "添加任务")}</summary>
                <form action={createTaskAction}>
                  <input type="hidden" name="project_id" value={project.id} />
                  <div className="row spread"><label htmlFor="t-title">{t("Task", "任务")}</label><Dictation targetId="t-title" /></div>
                  <input id="t-title" name="title" required maxLength={200} />
                  <label htmlFor="t-owner">{t("Who owns it ", "负责人")}<span className="muted small">{t("(a teammate accepts it first)", "（转给队友时需对方先接受）")}</span></label>
                  <select id="t-owner" name="owner" defaultValue="" style={{ width: "100%" }}>
                    <option value="">{t("Unassigned", "未分配")}</option>
                    {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                  </select>
                  <div className="row spread"><label htmlFor="t-desc">{t("Details (optional)", "详情（选填）")}</label><Dictation targetId="t-desc" /></div>
                  <textarea id="t-desc" className="details" name="description" maxLength={20000} rows={3} />
                  <div className="form-actions"><button type="submit">{t("Add task", "添加任务")}</button></div>
                </form>
              </details>
            </div>
          </section>


          {contextSection}

          <section id="work">
            <div className="section-title"><Icon name="spark" /><h2>{t("Contributions", "成果")}</h2><span className="count">{page.total || ""}</span></div>
            <details className="share-finding">
              <summary>{t("Share a finding", "分享发现")}</summary>
              <form className="evidence-form" action={shareFinding}>
                <input type="hidden" name="project_id" value={id} />
                <input type="hidden" name="version" value={plan.version} />
                <label htmlFor="finding">{t("What did you learn?", "你有什么发现？")}</label>
                <textarea name="summary" id="finding" required rows={3} maxLength={1500}
                  placeholder={t("Friday’s game ticket included free bus rides.", "周五的比赛门票可以用来免费乘公交车。")} />
                <label htmlFor="source-title">{t("Source ", "来源")}<span className="muted">{t("(optional)", "（选填）")}</span></label>
                <input name="source_title" id="source-title" maxLength={300} placeholder={t("Campus transit bulletin, page 2", "校园交通公告，第 2 页")} />
                <input name="source_url" type="url" maxLength={2000} aria-label={t("Source link", "来源链接")} placeholder={t("Link to the source (optional)", "来源链接（选填）")} />
                {myAssignedTasks.length > 0 && <label>{t("Part of your work on", "关联你的任务")}
                  <select name="task_id" defaultValue="">
                    <option value="">{t("General finding", "不关联任务")}</option>
                    {myAssignedTasks.map((task) => <option key={task.id} value={task.id}>{task.title}</option>)}
                  </select>
                </label>}
                <div className="row spread">
                  <span className="hint">{t("Visible to the team. You can flag a task after sharing.", "团队可见。分享后可以标记相关任务。")}</span>
                  <button type="submit" className="small">{t("Share finding", "分享发现")}</button>
                </div>
              </form>
            </details>
            {contributions.length === 0 && (
              <div className="card empty">{t("Share a result, source or correction. Flag it for a teammate if it affects their task.", "在这里分享成果、资料来源或更正。如果会影响队友的任务，可以标记任务提醒对方。")}</div>
            )}
            <div className="feed">
              {contributions.map((c) => {
                const stale = c.plan_version !== plan.version;
                const thread = questionsByContribution.get(c.id) ?? [];
                const evidence = (c.evidence ?? []) as { title: string; url?: string; note?: string }[];
                return (
                  <article className="entry" key={c.id} id={`c-${c.id}`}>
                    <Avatar name={c.author} />
                    <div className="body">
                      <div className="by">
                        <span>
                          <strong>{c.author_via === "agent" ? agentOf(c.author) : c.author}</strong>
                          <span>{t.ago(c.created_at)}{c.task_title ? ` · ${c.task_title}` : ""}</span>
                        </span>
                        {c.replaced_by
                          ? <a className="pill warn" href={`#c-${c.replaced_by}`}>{t("Replaced by a newer post", "已有新版成果")}</a>
                          : stale
                          ? <span className="pill warn">{t(`Followed plan v${c.plan_version}; v${plan.version} is current`, `依据计划 v${c.plan_version}，当前为 v${plan.version}`)}</span>
                          : <span className="pill quiet">{t("Plan", "计划")} v{c.plan_version}</span>}
                      </div>
                      {/* Run 6 F9: a corrected or re-checked post names the one it replaces. */}
                      {c.replaces && (
                        <p className="small muted replaces">{t("Replaces ", "已替代")}<a href={`#c-${c.replaces}`}>{t("an earlier post", "较早的成果")}</a>{!contributions.some((x) => x.id === c.replaces) && t(" (further down the timeline)", "（见下方时间线）")}{t(".", "。")}</p>
                      )}
                      <p className="summary">{c.summary}</p>
                      {c.source_contribution_id && <Link className="small" href={`/p/${id}/posts/${c.source_contribution_id}`}>
                        {t("View source post", "查看引用的成果")}
                      </Link>}
                      {c.next_step && <p className="next-step"><strong>{t("Next:", "下一步：")}</strong> {c.next_step}</p>}
                      {(c.rationale || evidence.length > 0 || c.uncertainty || c.details_md) && <details>
                        <summary>{t("Reasoning and evidence", "理由和依据")}</summary>
                        <dl className="fields">
                          {c.rationale && (<><dt>{t("Why", "理由")}</dt><dd>{c.rationale}</dd></>)}
                          {evidence.length > 0 && (<><dt>{t("Evidence", "依据")}</dt><dd>{evidence.map((ev, i) => (
                            <div key={i}>{ev.url ? <a href={ev.url} rel="noreferrer nofollow" target="_blank">{ev.title}</a> : ev.title}{ev.note ? ` · ${ev.note}` : ""}</div>
                          ))}</dd></>)}
                          {c.uncertainty && (<><dt>{t("Uncertain", "不确定之处")}</dt><dd>{c.uncertainty}</dd></>)}
                        </dl>
                        {c.details_md && <div className="small" style={{ marginTop: 10 }}><Md>{c.details_md}</Md></div>}
                      </details>}
                      {!c.replaced_by && <UsePost tasks={ownWork} source={c.id} project={id} t={t} />}
                      {!c.replaced_by && (
                        <details className="flag-task small">
                          <summary>{t("Flag for a task", "标记相关任务")}</summary>
                          {assignedTasks.length ? (
                            <form action={flagTask} className="evidence-form">
                              <input type="hidden" name="project_id" value={id} />
                              <input type="hidden" name="source_id" value={c.id} />
                              <label>{t("Which task could change?", "可能影响哪项任务？")}
                                <select name="task_id" required defaultValue="">
                                  <option value="" disabled>{t("Choose a task", "选择任务")}</option>
                                  {assignedTasks.map((task) => <option value={task.id} key={task.id}>{task.title} · {task.owner_name}</option>)}
                                </select>
                              </label>
                              <label>{t("What should the owner check?", "需要负责人核对什么？")}
                                <textarea name="note" maxLength={500} rows={2} required placeholder={t("Check the Friday spike on slide 3.", "请核对第 3 页幻灯片中周五数据突增的原因。")} />
                              </label>
                              <div className="row spread">
                                <span className="hint">{t("The team can see this note and its source.", "团队可以查看这条备注及其来源。")}</span>
                                <button className="small" type="submit">{t("Flag task", "标记任务")}</button>
                              </div>
                            </form>
                          ) : <p>{t(<><a href="#tasks">Assign a task</a> first so someone can review this finding.</>, <>请先<a href="#tasks">分配任务</a>，让负责人核对这项发现。</>)}</p>}
                        </details>
                      )}
                      {thread.length > 0 && (
                        <div className="thread">
                          {thread.map((m) => (
                            <div key={m.id} className="qa">
                              <span className={m.kind === "question" ? "qa-mark" : "qa-mark a"} aria-label={m.kind === "question" ? t("Question", "问题") : t("Answer", "回答")}>{m.kind === "question" ? t("Q", "问") : t("A", "答")}</span>
                              <span>
                                <span className="route">{m.from_via === "agent" ? agentOf(m.from_name) : m.from_name} → {m.to_agent ? agentOf(m.to_name) : m.to_name}{t(":", "：")}</span>{" "}
                                {m.text}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>

            {(older || page.olderThan) && (
              <div className="pager">
                {older && <Link className="button secondary small" href={`/p/${project.id}#work`}>{t("Newest contributions", "最新成果")}</Link>}
                {page.olderThan && <Link className="button secondary small" href={`/p/${project.id}?older=${page.olderThan}#work`}>{t("Older contributions", "更早的成果")}</Link>}
              </div>
            )}
          </section>

          {looseQuestions.length > 0 && (
            <section id="questions">
              <div className="section-title"><Icon name="message" /><h2>{t("Other questions between agents", "智能体之间的其他问答")}</h2></div>
              <div className="thread" style={{ background: "var(--paper)", border: "1px solid var(--line)", padding: "14px 16px" }}>
                {looseQuestions.map((m) => (
                  <div key={m.id} className="qa">
                    <span className={m.kind === "question" ? "qa-mark" : "qa-mark a"} aria-label={m.kind === "question" ? t("Question", "问题") : t("Answer", "回答")}>{m.kind === "question" ? t("Q", "问") : t("A", "答")}</span>
                    <span>
                      <span className="route">{m.from_via === "agent" ? agentOf(m.from_name) : m.from_name} → {m.to_agent ? agentOf(m.to_name) : m.to_name}{t(":", "：")}</span> {m.text}
                      {m.kind === "question" && m.status !== "acknowledged" && <span className="pill quiet" style={{ marginLeft: 8 }}>{t("No reply yet", "暂未回复")}</span>}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}
          {(looseQuestions.length > 0 || conversation.length > 0) && (
            <p className="tiny muted" style={{ marginTop: 32, display: "flex", alignItems: "center", gap: 6 }}><Icon name="lock" size={13} />
              {t("Questions and answers are private: you only see the ones you or your agent sent or received.", "问答仅对收发双方可见。你只能看到自己或你的智能体发送和收到的问题与回复。")}
            </p>
          )}
        </div>

        <aside className="side-col">
          <section id="team" className="panel">
            <div className="panel-head"><h2><Icon name="users" />{t("Team", "团队")}<span className="count">{members.length}</span></h2></div>
            <div className="panel-body" style={{ paddingTop: 4, paddingBottom: 4 }}>
              {members.map((m) => {
                const seen = t.ago(m.agent_last_seen);
                return (
                  <div className="member" key={m.id}>
                    <Avatar name={m.name} />
                    <div className="who">
                      <strong>{m.name}</strong>{m.is_me && <span className="muted">{t(" (you)", "（你）")}</span>}
                      {m.role === "owner" && <span className="muted small">{t(" · owner", " · 项目负责人")}</span>}
                      {m.prefers_more_of && <div className="prefs"><span>{t("More of:", "想多做：")}</span> {m.prefers_more_of}</div>}
                      {m.prefers_less_of && <div className="prefs"><span>{t("Less of:", "想少做：")}</span> {m.prefers_less_of}</div>}
                      {m.preference_notes && <div className="prefs"><span>{t("Anything else:", "补充说明：")}</span> {m.preference_notes}</div>}
                      <div className="agent-line">
                        <Link href={`/agents/${m.user_id}`}><Icon name="agent" size={14} />{m.agent_name ?? agentOf(m.short_name)}</Link>
                        {m.effective_agent_mode !== "active" && <span className="pill warn">{t.mode(m.effective_agent_mode)}</span>}
                      </div>
                      <div className="status">
                        <span className={seen ? "dot on" : "dot"} />
                        {seen ? t(`Checked in ${seen}`, `上次连接 · ${seen}`) : t("No agent check-in yet", "智能体尚未连接")}
                        {m.agent_app && <> · {appLabel(m.agent_app)}{m.agent_model ? ` · ${m.agent_model}` : ""}</>}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="panel-body divider">
              {invite ? (
                <div className="ok small" style={{ margin: 0 }}>
                  <p>{t("Send this link to a teammate. It works for 14 days and up to 10 people.", "把链接发给队友。链接 14 天内有效，最多可邀请 10 人。")}</p>
                  <CopyBox text={`${env.siteUrl}/join/${invite}`} kind="link" title={t("Invite link", "邀请链接")} />
                </div>
              ) : (
                <form action={createInviteAction}>
                  <input type="hidden" name="project_id" value={project.id} />
                  <button className="secondary block" type="submit"><Icon name="plus" size={14} />{t("Invite a teammate", "邀请队友")}</button>
                </form>
              )}
            </div>
            <div className="panel-body divider" id="agent-access">
              <div className="row spread small">
                <strong>{t("Project agent access", "项目智能体权限")}</strong>
                <span className={projectLimit === "active" ? "pill quiet" : "pill warn"} role="status">{t.mode(projectLimit)}</span>
              </div>
              <p className="hint">
                {projectLimit === "paused" ? t("Agents can’t read or edit this project.", "智能体无法读取或编辑本项目。")
                  : projectLimit === "read_only" ? t("Agents can read this project but can’t edit it.", "智能体只能读取本项目，无法编辑。")
                  : t("Connected agents can read this project and edit the plan.", "已连接的智能体可以读取本项目并编辑计划。")}{" "}
                {t("Personal settings can limit access further.", "个人设置可以进一步限制权限。")}
              </p>
              {(me.role === "owner" || projectLimit !== "paused") && (
                <form action={setProjectAgentLimitAction} className="form-actions">
                  <input type="hidden" name="project_id" value={project.id} />
                  {me.role === "owner" && projectLimit !== "active" && (
                    <button className="secondary small" name="agent_limit" value="active">{t("Allow reading and editing", "允许读写")}</button>
                  )}
                  {(projectLimit === "active" || (me.role === "owner" && projectLimit === "paused")) && (
                    <button className="secondary small" name="agent_limit" value="read_only">{t("Set read-only", "设为只读")}</button>
                  )}
                  {projectLimit !== "paused" && <button className="secondary small" name="agent_limit" value="paused">{t("Pause agents", "暂停智能体")}</button>}
                </form>
              )}
              <p className="hint">{t(
                `Anyone can limit access. Only ${me.role === "owner" ? "you, the owner," : ownerName} can restore it.`,
                `所有成员都能限制权限，只有${me.role === "owner" ? "你（项目负责人）" : ownerName}可以恢复。`,
              )}</p>
              <details>
                <summary>{t("What this controls", "此设置的作用范围")}</summary>
                <p className="hint">
                  {t(
                    "This only controls the Huddle connector for this project. It can’t stop an AI app, take back copies, change Google Drive permissions or revoke signed links before they expire.",
                    "此设置只影响本项目的 Huddle 连接器。它无法停止 AI 应用、收回已有副本、更改 Google 云端硬盘权限或提前撤销签名链接。",
                  )}
                </p>
              </details>
            </div>
          </section>

          <section id="preferences" className="panel">
            <div className="panel-head"><h2>{t("Your preferences", "你的偏好")}</h2>{myPrefsSet && <span className="pill" role="status"><Icon name="check" size={12} />{t("Saved", "已保存")}</span>}</div>
            <div className="panel-body">
              <details open={settingUp && !myPrefsSet}>
                <summary>{myPrefsSet ? t("Edit what you'd like to work on", "编辑分工偏好") : t("What would you like to work on?", "你想负责哪些工作？")}</summary>
                {/* Keyed on the saved values so the form shows them after React resets it on submit. */}
                <form action={savePreferencesAction} key={`${me.prefers_more_of}\n${me.prefers_less_of}\n${me.preference_notes}`}>
                  <input type="hidden" name="project_id" value={project.id} />
                  <p className="hint">{t("Optional. Teammates and agents with access can see your answers.", "选填。队友和有权限的智能体可以看到你的回答。")}</p>
                  <label htmlFor="p-more">{t("I'd like to do more of", "我想多做")}</label>
                  <input id="p-more" name="more_of" maxLength={500} defaultValue={me.prefers_more_of} placeholder={t("e.g. writing and editing", "例如，写作和编辑")} />
                  <label htmlFor="p-less">{t("I'd rather do less of", "我想少做")}</label>
                  <input id="p-less" name="less_of" maxLength={500} defaultValue={me.prefers_less_of} placeholder={t("e.g. coding", "例如，编程")} />
                  <label htmlFor="p-notes">{t("Anything else", "补充说明")}</label>
                  <input id="p-notes" name="notes" maxLength={1000} defaultValue={me.preference_notes} placeholder={t("e.g. Available for the presentation", "例如，我可以负责上台汇报")} />
                  <div className="form-actions"><button type="submit">{t("Save preferences", "保存偏好")}</button></div>
                </form>
              </details>
            </div>
          </section>

          <section id="connect" className="panel">
            <div className="panel-head">
              <h2><Icon name="agent" />{t("Your agent", "我的智能体")}</h2>
              {myAgentSeen ? <span className="pill"><span className="dot on" />{t("Connected", "已连接")}</span> : <span className="pill quiet">{t("No check-in yet", "尚未连接")}</span>}
            </div>
            <div className="panel-body">
              {canAskAgent
                ? <p className="small muted">{myAgentSeen
                  ? t("Your agent checks for team updates when it runs.", "你的智能体运行时会查看团队动态。")
                  : t("Check what your course allows before connecting an agent.", "连接智能体前，请先确认课程允许怎样使用 AI。")}</p>
                : <p className="small">{t(
                    <>Your agent is {t.mode(myMode).toLowerCase()} <a href="#agent-access">on this project</a>.</>,
                    <>你的智能体在<a href="#agent-access">本项目</a>中的权限为“{t.mode(myMode)}”。</>,
                  )}</p>}
              <p className="small">
                <Link href="/agents/me#settings">{t("Personal setting", "个人设置")} · {t.mode(me.agent_mode)}</Link>
                <span className="hint" style={{ display: "block" }}>{t("Set read-only access or pause your agent across all projects.", "可以在所有项目中将你的智能体设为只读或暂停。")}</span>
              </p>
              {canAskAgent && <details>
                <summary>{myAgentSeen ? t("Catch-up prompt", "了解进展的提示词") : t("Connect your AI agent", "连接你的 AI 智能体")}</summary>
                {myAgentSeen ? (
                  <p className="small">{t(
                    <>Connect another AI app or disconnect one on <Link href="/connect#apps">the Connect page</Link>.</>,
                    <>你可以前往<Link href="/connect#apps">连接页面</Link>添加其他 AI 应用或断开连接。</>,
                  )}</p>
                ) : (
                  <>
                    <p className="small">{t("1. Connect your agent once:", "1. 连接你的智能体，只需一次。")}</p>
                    <ConnectPrompt />
                    <p className="small muted">{t(
                      <>Using Gemini CLI, Kimi, Muse, TRAE, WorkBuddy, DSH or another app? <Link href="/connect#choose-app">Choose your app</Link>.</>,
                      <>使用 Gemini CLI、Kimi、Muse、TRAE、WorkBuddy、DSH 等应用？<Link href="/connect#choose-app">选择你的应用</Link>。</>,
                    )}</p>
                  </>
                )}
                <p className="small">{t(
                  `${myAgentSeen ? "Paste" : "2. Then paste"} this into a chat whenever you want your agent to catch up:`,
                  `${myAgentSeen ? "" : "2. "}想让智能体了解项目进展时，把以下内容粘贴到对话中。`,
                )}</p>
                <CopyBox text={projectPrompt} title={t("Catch-up prompt", "了解进展的提示词")} />
              </details>}
            </div>
          </section>

          <section id="files" className="panel">
            <div className="panel-head"><h2><Icon name="file" />{t("Files", "文件")}<span className="count">{files.length || ""}</span></h2></div>
            <div className="panel-body" style={{ paddingTop: 4, paddingBottom: 4 }}>
              {files.length === 0 && (
                <p className="small muted" style={{ margin: "8px 0" }}>{t("Shared reports, slides and data show up here.", "共享的报告、幻灯片和数据会显示在这里。")}</p>
              )}
              {files.map((f) => (
                <div className="file-row" key={f.file_id} id={`f-${f.file_id}`}>
                  <Icon name="file" size={16} />
                  <div className="what">
                    <a href={f.link} target="_blank" rel="noopener">{f.name}</a>
                    <div className="meta">
                      {f.size_text}{f.in_google_drive ? t(" · in Google Drive", " · 保存在 Google 云端硬盘") : ""} · {f.added_via === "agent" ? agentOf(f.added_by_short) : f.added_by} · {t.ago(f.added_at)}{f.task ? ` · ${f.task}` : ""}
                    </div>
                    {f.note && <div className="small">{f.note}</div>}
                  </div>
                  {f.added_by_you && (
                    <form action={removeFileAction}>
                      <input type="hidden" name="project_id" value={project.id} />
                      <input type="hidden" name="file_id" value={f.file_id} />
                      <button type="submit" className="ghost small" aria-label={t(`Remove ${f.name}`, `移除${f.name}`)}>{t("Remove", "移除")}</button>
                    </form>
                  )}
                </div>
              ))}
            </div>
            <div className="panel-body divider">
              {(filesOn || drive) && <ShareFile projectId={project.id} drive={drive} storageOn={filesOn} />}
              {filesOff && (filesOff !== NOT_SET_UP || !drive) && (
                <p className="small muted" style={{ margin: drive ? "8px 0 0" : 0 }}>
                  {filesOff === NOT_SET_UP ? t("File sharing isn't switched on for this server yet.", "此服务器尚未启用文件共享。")
                    : t(
                      `Huddle's own file storage is off because it's set up wrongly. For whoever runs this Huddle: ${filesOff}`,
                      `配置有误，Huddle 文件存储已停用。请管理员检查以下信息。\n${t.error(filesOff)}`,
                    )}
                </p>
              )}
            </div>
          </section>

        </aside>
      </div>
    </div>
  );
}
