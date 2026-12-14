import Link from "next/link";
import { taskPath, UsePost } from "./UsePost";
import { checkAction } from "@/app/p/[id]/checks/actions";
import { Icon } from "./Icon";
import { getText } from "@/lib/language-server";
import type { ForYou } from "@/services/for-you";
import { taskStateNote } from "@/lib/task-state";
import { answerMyTaskAction, answerTakeoverAction, answerTaskOfferAction, requestTakeoverAction } from "@/app/actions";

const handoverNotes: Record<string, string> = {
  proposed: "还没有人接下这项任务。",
  accepted: "还没有人开始做。",
  in_progress: "已有进展，请接着做。",
  waiting: "开始前请先了解还在等什么。",
  in_review: "工作已完成，正在等待审核。",
  done: "这项任务已完成。",
  cancelled: "这项任务已取消。",
  declined: "这项任务已被拒绝。",
};

const list = (xs: string[]) => (xs.length <= 2 ? xs.join(" and ") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

/** The top of a project page: what changed since your last visit and what's waiting for you. Hidden when there's nothing. */
export async function ForYouPanel({ data, projectId, canAskAgent, agentLabels }: {
  data: ForYou;
  projectId: string;
  canAskAgent: boolean;
  agentLabels: ReadonlyMap<string, string>;
}) {
  const t = await getText();
  const author = (label: string) => agentLabels.get(label) ?? label;
  const handover = (state: string) => t(taskStateNote(state), [t.taskState(state), handoverNotes[state]].filter(Boolean).join(" · "));
  const ownWork = data.tasks.filter(task => task.state !== "proposed");
  const c = data.changes;
  const changes: string[] = [];
  if (c.contributions > 0) changes.push(t(
    `${list(c.contributors)} shared ${c.contributions === 1 ? "a contribution" : `${c.contributions} contributions`}`,
    `${c.contributors.map(author).join("、")}分享了 ${c.contributions} 项成果`,
  ));
  if (c.planVersion) changes.push(t(`the plan changed (now v${c.planVersion})`, `计划已更新至 v${c.planVersion}`));
  if (c.joined.length > 0) changes.push(t(`${list(c.joined)} joined`, `${c.joined.join("、")}加入了项目`));
  if (c.answers > 0) changes.push(t(
    `${list(c.answeredBy)} answered ${c.answers === 1 ? "a request of yours" : `${c.answers} of your requests`} (see Decisions and your agent's inbox)`,
    `${c.answeredBy.join("、")}回复了你的 ${c.answers} 个请求（见“决策”和智能体收件箱）`,
  ));
  if (c.decisions > 0) changes.push(t(
    `${c.decisions === 1 ? "a new decision needs" : `${c.decisions} new decisions need`} you (under Needs you)`,
    `“待确认”里有 ${c.decisions} 个新问题需要你答复`,
  ));
  // Decisions from before your last visit that you still haven't answered (run 4 F6: "Nothing new" sat next to "Needs you 2").
  const older = data.decisionsWaiting - c.decisions;
  const stillWaiting = older > 0 ? t(
    ` ${older === 1 ? "A decision still needs" : `${older} decisions still need`} you, under Needs you.`,
    `“待确认”里还有 ${older} 个之前的问题等你答复。`,
  ) : "";
  const nothing = changes.length === 0 && data.tasks.length === 0 && data.questions.length === 0 && data.mentions.length === 0
    && data.newcomers.length === 0 && data.offers.length === 0 && data.takeoverRequests.length === 0
    && data.openOffers.length === 0 && data.myTakeoverRequests.length === 0 && data.notes.length === 0 && data.flags.length === 0;
  if (nothing) return null;

  return (
    <section className="panel for-you" aria-labelledby="for-you-title">
      <div className="panel-head"><h2 id="for-you-title"><Icon name="spark" />{t("For you", "给你的提醒")}</h2></div>
      <div className="panel-body">
        {data.flags.length > 0 && (
          <div className="for-you-group">
            <h3>{t("Check your work", "需要核对的任务")}</h3>
            {data.flags.map((flag) => (
              <div className="evidence-alert" key={flag.id}>
                <strong>{flag.title}</strong>
                <p>{t(`${flag.by} flagged a change. `, `${author(flag.by)}标记了一处变化。`)}{flag.note}</p>
                <div className="row">
                  <Link className="button secondary small" href={`/p/${projectId}/checks/${flag.id}`}>{t("Review evidence", "核对依据")}</Link>
                  {flag.answered ? <span className="small">{t("Agent reply ready", "智能体已回复")}</span>
                    : flag.waiting ? <span className="small muted">{t("Waiting for your agent", "等待你的智能体回复")}</span>
                    : canAskAgent && (
                      <form action={checkAction}>
                        <input type="hidden" name="project_id" value={projectId} />
                        <input type="hidden" name="note_id" value={flag.id} />
                        <button name="action" value="ask" className="ghost small"><Icon name="spark" />{t("Ask my agent to check", "请我的智能体核对")}</button>
                      </form>
                    )}
                </div>
                {canAskAgent && !flag.answered && !flag.waiting && <p className="hint">{t("Your agent can reply to the team at its next check-in.", "你的智能体下次连接时就可以回复团队。")}</p>}
              </div>
            ))}
          </div>
        )}
        {data.lastVisit && (
          <p className="for-you-since">
            {changes.length > 0
              ? t(`Since your last visit ${t.ago(data.lastVisit)}: ${list(changes)}.`, `自你上次访问（${t.ago(data.lastVisit)}）以来，${changes.join("，")}。`)
              : t(`No new contributions, plan changes or answers since your last visit ${t.ago(data.lastVisit)}.`, `自你上次访问（${t.ago(data.lastVisit)}）以来，没有新的成果、计划变更或回复。`)}
            {stillWaiting}
          </p>
        )}
        {data.newcomers.length > 0 && (
          <div className="for-you-group">
            <h3>{t("New teammates", "新队友")}</h3>
            {data.newcomers.map((m) => (
              <p key={m.name} className="for-you-item"><strong>{m.name}</strong>{t(` joined ${t.ago(m.joinedAt)} and has no tasks yet.`, `加入了团队（${t.ago(m.joinedAt)}），还没有任务。`)}
                <span className="muted">{t(
                  <> Suggest one under <a href="#tasks">Who&apos;s doing what</a>{canAskAgent && ", or ask your agent to"}.</>,
                  <>可以在<a href="#tasks">任务分工</a>里推荐一项任务{canAskAgent && "，也可以请你的智能体推荐"}。</>,
                )}</span></p>
            ))}
          </div>
        )}
        {data.mentions.length > 0 && (
          <div className="for-you-group">
            <h3>{t("Next steps that mention you", "提到你的后续安排")}</h3>
            {data.mentions.map((m) => (
              <div key={m.id} className="for-you-item">
                {m.replaced && <span className="pill warn">{t("Earlier request · post corrected", "原请求 · 成果已更正")}</span>}{" "}
                <strong>{m.author}{m.byAgent && t("'s agent", "的智能体")}{t(": ", "：")}</strong>{m.nextStep}
                <span className="muted"> · {t.ago(m.createdAt)}</span>
                {" "}<Link className="small" href={`/p/${projectId}/posts/${m.id}`}>{t("Read post", "查看成果")}</Link>
                <UsePost tasks={ownWork} project={projectId} source={m.id} t={t} />
              </div>
            ))}
          </div>
        )}
        {data.questions.length > 0 && (
          <div className="for-you-group">
            <h3>{data.questions.every((q) => q.toAgent) ? t("Questions waiting for your agent", "等你的智能体回答的问题") : t("Questions waiting for you", "等你回答的问题")}</h3>
            {data.questions.map((q) => (
              <p key={q.id} className="for-you-item"><strong>{q.from}{q.fromAgent && t("'s agent", "的智能体")}{t(": ", "：")}</strong>{q.text}
                <span className="muted"> · {t.ago(q.createdAt)}</span></p>
            ))}
            {data.questions.some((q) => q.toAgent) && <p className="hint">
              {canAskAgent
                ? t("Ask your agent to check Huddle if a question is urgent.", "如果问题紧急，请让你的智能体查看 Huddle。")
                : t(<>Your agent can’t reply with its <a href="#agent-access">current access</a>.</>, <>按<a href="#agent-access">当前权限</a>，你的智能体无法回复。</>)}
            </p>}
          </div>
        )}
        {data.takeoverRequests.length > 0 && (
          <div className="for-you-group">
            <h3>{t("Asking to take over your tasks", "队友申请接手你的任务")}</h3>
            <ul className="for-you-tasks">
              {data.takeoverRequests.map((task) => (
                <li key={task.id}><a href={`#task-${task.id}`}>{task.title}</a> <span className="muted small">{t(`${task.from} asks to take it over`, `${task.from}申请接手`)}{task.note ? `${t(": ", "：")}${task.note}` : ""}</span>
                  <form action={answerTakeoverAction}>
                    <input type="hidden" name="project_id" value={projectId} />
                    <input type="hidden" name="task_id" value={task.id} />
                    <button className="small" type="submit" name="choice" value="accept">{t(`Let ${task.fromShort} take it`, `交给${task.fromShort}`)}</button>
                    <button className="ghost small" type="submit" name="choice" value="decline">{t("Keep it", "继续负责")}</button>
                  </form>
                </li>
              ))}
            </ul>
          </div>
        )}
        {data.notes.length > 0 && (
          <div className="for-you-group">
            <h3>{t("Notes on your tasks", "你收到的任务备注")}</h3>
            {data.notes.map((n) => (
              <p key={n.id} className="for-you-item"><a href={`#task-${n.taskId}`}>{n.title}</a>{t(": ", " · ")}<strong>{author(n.by)}{t(": ", "：")}</strong>{n.note}
                <span className="muted"> · {t.ago(n.createdAt)}{t(". Edit the task if it should change.", "。如有变化，请编辑任务。")}</span></p>
            ))}
          </div>
        )}
        {data.openOffers.length > 0 && (
          <div className="for-you-group">
            <h3>{t("Up for grabs", "可以接手的任务")}</h3>
            <ul className="for-you-tasks">
              {data.openOffers.map((task) => (
                <li key={task.id}><a href={`#task-${task.id}`}>{task.title}</a> <span className="muted small">{t(`${task.from} offers it to anyone`, `${task.from}愿意把任务交给任何队友`)}{task.note ? `${t(": ", "：")}${task.note}` : ""}</span>
                  {/* A task changes hands in the state it's in (live check Nov 18, F3). */}
                  <span className="handover-state small">{handover(task.state)}</span>
                  <form action={requestTakeoverAction}>
                    <input type="hidden" name="project_id" value={projectId} />
                    <input type="hidden" name="task_id" value={task.id} />
                    <button className="small" type="submit">{t("Take it", "接手")}</button>
                  </form>
                </li>
              ))}
            </ul>
          </div>
        )}
        {data.myTakeoverRequests.length > 0 && (
          <div className="for-you-group">
            <h3>{t("You asked to take over", "你申请接手的任务")}</h3>
            {data.myTakeoverRequests.map((task) => (
              <p key={task.id} className="for-you-item"><a href={`#task-${task.id}`}>{task.title}</a> <span className="muted">· {t(`waiting for ${task.owner} to say yes`, `等待${task.owner}同意`)}</span></p>
            ))}
          </div>
        )}
        {data.offers.length > 0 && (
          <div className="for-you-group">
            <h3>{t("Handed to you", "等你接手的任务")}</h3>
            <ul className="for-you-tasks">
              {data.offers.map((task) => (
                <li key={task.id}><a href={`#task-${task.id}`}>{task.title}</a> <span className="muted small">{t(`from ${task.from}`, `来自${task.from}`)}{task.note ? `${t(": ", "：")}${task.note}` : ""}</span>
                  <span className="handover-state small">{handover(task.state)}{t(" It keeps this state when you accept.", "接手后状态不变。")}</span>
                  <form action={answerTaskOfferAction}>
                    <input type="hidden" name="project_id" value={projectId} />
                    <input type="hidden" name="task_id" value={task.id} />
                    <button className="small" type="submit" name="choice" value="accept">{t("Accept", "接受")}</button>
                    <button className="ghost small" type="submit" name="choice" value="decline">{t("Decline", "拒绝")}</button>
                  </form>
                </li>
              ))}
            </ul>
          </div>
        )}
        {data.tasks.length > 0 && (
          <div className="for-you-group">
            <h3>{t("Your tasks", "你的任务")}</h3>
            <ul className="for-you-tasks">
              {data.tasks.map((task) => (
                <li key={task.id}>
                  {task.state === "proposed" ? (
                    <><a href="#tasks">{task.title}</a> <span className="pill warn">{t("Suggested, waiting for you", "建议给你，待确认")}</span></>
                  ) : (
                    <Link className="start-task" href={taskPath(projectId, task.id)} prefetch={false}>
                      <span>{task.title}</span>
                      <span className="pill quiet">{t.taskState(task.state)}</span>
                      <Icon name="arrow" />
                    </Link>
                  )}
                  {task.state === "proposed" && (
                    <form action={answerMyTaskAction}>
                      <input type="hidden" name="project_id" value={projectId} />
                      <input type="hidden" name="task_id" value={task.id} />
                      <button className="small" type="submit" name="choice" value="accept">{t("Accept", "接受")}</button>
                      <button className="ghost small" type="submit" name="choice" value="decline">{t("Decline", "拒绝")}</button>
                    </form>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
