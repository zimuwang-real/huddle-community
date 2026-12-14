import Link from "next/link";
import { notFound } from "next/navigation";
import { LiveRefresh } from "@/components/LiveRefresh";
import { Md } from "@/components/Md";
import { taskPath } from "@/components/UsePost";
import { HuddleError } from "@/lib/errors";
import { requireHuman } from "@/lib/human";
import { Post } from "@/components/WorkPost";
import { getText } from "@/lib/language-server";
import { taskPrompt } from "@/lib/task-prompt";
import { getProject, projectActivity } from "@/services/projects";
import { uuid } from "@/services/schemas";
import { getTaskWork } from "@/services/task-work";
import { ShareWork, TaskPrompt } from "./TaskTools";

function missing(e: unknown): never {
  if (e instanceof HuddleError && ["not_member", "not_found"].includes(e.code)) notFound();
  throw e;
}

type Params = { params: Promise<{ id: string; taskId: string }>; searchParams: Promise<{ source?: string }> };

export default async function WorkOnTask({ params, searchParams }: Params) {
  const t = await getText();
  const { id, taskId } = await params;
  const { source } = await searchParams;

  if (!uuid.safeParse(id).success || !uuid.safeParse(taskId).success ||
      (source !== undefined && !uuid.safeParse(source).success)) notFound();
  const back = `/p/${id}`;
  const { actor } = await requireHuman(taskPath(id, taskId, source));
  const marker = await projectActivity(actor, id).catch(missing);
  const [view, work] = await Promise.all([
    getProject(actor, id), getTaskWork(actor, id, taskId, source),
  ]).catch(missing);
  const { plan, project } = view;
  const { latest, task } = work;
  const mode = view.members.find(m => m.is_me)?.effective_agent_mode;
  const notes = view.tasks.find(item => item.id === taskId)?.notes ?? [];
  const chosen = source ? work.source : null;
  const review = task.state === "waiting" || task.state === "in_review";
  const prompt = mode === "active" || mode === "read_only" ? taskPrompt({
    projectId: id, taskId, sourceId: chosen?.id ?? null, latestId: latest?.id ?? null, zh: t.zh,
  }) : null;

  return (
    <article className="wide task-page">
      <header className="page-head">
        <nav className="crumbs" aria-label={t("Breadcrumb", "当前位置")}>
          <Link href={back}>{project.title}</Link><span className="sep">/</span>
          <Link href={`${back}#task-${taskId}`}>{t("My task", "我的任务")}</Link>
          <span className="pill quiet">{t.taskState(task.state)}</span>
        </nav>
        <h1>{task.title}</h1>
        {task.description && <Md>{task.description}</Md>}
        <div className="row small work-jump">
          {prompt && <a href="#with-ai">{t("Work with AI", "与 AI 协作")} ↓</a>}
          <a href="#share">{t("Share your work", "分享成果")} ↓</a>
        </div>
      </header>
      <LiveRefresh projectId={id} marker={marker} />
      <div className="task-grid">
        <div>
          {latest && <section className="panel">
            <div className="panel-head"><h2>{t("Latest on this task", "本任务的最新成果")}</h2></div>
            <div className="panel-body"><Post projectId={id} post={latest} t={t} version={plan.version} /></div>
          </section>}
          {(work.source || work.recent.length > 0) && <section className="panel">
            <div className="panel-head">
              <h2>{chosen ? t("Selected work", "已选成果") : t("Latest from the team", "团队最新成果")}</h2>
              {work.source && <Link scroll={false} className="small" href={taskPath(id, taskId, chosen ? undefined : work.source.id)}>
                {chosen ? t("Remove selection", "取消选择") : t("Use this post", "使用此成果")}
              </Link>}
            </div>
            <div className="panel-body">
              {work.source && <>
                {source && source !== work.source.id && <p className="notice">{t("You’re seeing the corrected version.", "当前显示的是更正后的版本。")}</p>}
                <Post key={work.source.id} projectId={id} post={work.source} expanded={!!chosen} t={t} version={plan.version} />
              </>}
              {work.recent.length > 0 && <details className="other-posts">
                <summary>{t("More team posts", "选择其他团队成果")}</summary>
                {work.recent.map(p => <Link key={p.id} scroll={false} href={taskPath(id, taskId, p.id)}>
                  <span className="small muted">{p.author}{p.byAgent && t("’s agent", "的智能体")} · {t.ago(p.createdAt)}</span>
                  <span>{p.summary}</span>
                </Link>)}
              </details>}
            </div>
          </section>}
          <section className="panel">
            <div className="panel-body">
              {notes.map(n => <p key={n.id}><strong>{n.by}</strong> · {n.note}
                {n.source_contribution_id && <> · <Link href={`${back}/checks/${n.id}`}>{n.reviewed_at ? t("Reviewed", "已核对") : t("Review evidence", "核对依据")}</Link></>}
              </p>)}
              <details open={!work.source && !latest}>
                <summary>{t("Project plan", "项目计划")} · v{plan.version}</summary>
                <Md>{plan.body_md}</Md>
              </details>
            </div>
          </section>
        </div>
        <div>
          <section className="panel" id="with-ai">
            <div className="panel-head"><h2>{t("Work with AI", "与 AI 协作")}</h2></div>
            <div className="panel-body">
              {prompt ? <>
                <p className="small">{review
                  ? t("Paste this into your connected AI chat to check the work for gaps.", "粘贴到已连接的 AI 对话中，请它检查遗漏之处。")
                  : t("Paste this into your connected AI chat. Ask for a draft based on your task, the plan and any post you select.", "粘贴到已连接的 AI 对话中，请它参考任务、计划和你选中的成果起草。")}</p>
                <TaskPrompt key={prompt} text={prompt} />
              </> : <p className="small">{t("AI access is paused. You can still share your work.", "AI 访问已暂停。你仍可分享成果。")}{" "}
                <Link href={`${back}#agent-access`}>{t("View access", "查看权限")}</Link></p>}
            </div>
          </section>
          <section className="panel" id="share">
            <div className="panel-head"><h2>{t("Share your work", "分享成果")}</h2></div>
            <div className="panel-body"><ShareWork key={taskId} project={id} task={taskId} version={plan.version}
              source={chosen && { id: chosen.id, author: chosen.author, byAgent: chosen.byAgent }} /></div>
          </section>
        </div>
      </div>
    </article>
  );
}
