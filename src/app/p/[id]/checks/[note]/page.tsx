import Link from "next/link";
import { notFound } from "next/navigation";
import { CopyBox } from "@/components/CopyButton";
import { Icon } from "@/components/Icon";
import { LiveRefresh } from "@/components/LiveRefresh";
import { Md } from "@/components/Md";
import { HuddleError } from "@/lib/errors";
import { requireHuman } from "@/lib/human";
import type { Translate } from "@/lib/language";
import { getText } from "@/lib/language-server";
import { projectActivity } from "@/services/projects";
import { isEvidenceLink, uuid } from "@/services/schemas";
import { taskEvidence, type EvidencePost } from "@/services/task-evidence";
import { checkAction } from "../actions";

function Post({ post, t }: { post: EvidencePost; t: Translate }) {
  return (
    <div className="review-post">
      <p className="small muted">{post.author}{post.author_via === "agent" && t("’s agent", "的智能体")} · {t.ago(post.created_at)} · {t("Plan", "计划")} v{post.plan_version}</p>
      <p><strong>{post.summary}</strong></p>
      {post.body_md && <Md>{post.body_md}</Md>}
      {post.rationale && <p>{post.rationale}</p>}
      {post.uncertainty && <p className="small muted">{t("Still uncertain", "尚不确定")} · {post.uncertainty}</p>}
      {post.evidence?.map((ev, i) => (
        <div key={i} className="review-source small">
          <Icon name="file" />
          <div>
            {ev.url && isEvidenceLink(ev.url)
              ? <a href={ev.url} target="_blank" rel="noreferrer nofollow">{ev.title}</a>
              : <strong>{ev.title}</strong>}
            {ev.note && <div>{ev.note}</div>}
          </div>
        </div>
      ))}
    </div>
  );
}

type Params = { params: Promise<{ id: string; note: string }>; searchParams: Promise<{ error?: string }> };

export default async function ReviewEvidence({ params, searchParams }: Params) {
  const t = await getText();
  const { id, note } = await params;
  const { error } = await searchParams;
  if (!uuid.safeParse(id).success || !uuid.safeParse(note).success) notFound();
  const back = `/p/${id}`;
  const { actor } = await requireHuman(`${back}/checks/${note}`);
  const marker = await projectActivity(actor, id).catch((e) => {
    if (e instanceof HuddleError && e.code === "not_member") notFound();
    throw e;
  });
  const data = await taskEvidence(actor, id, note);
  if (!data) notFound();
  const { note: n, source, work, replacement } = data;
  const active = n.mode === "active";
  const waiting = n.check_id && !n.checked_at;
  const archived = n.state === "cancelled" || n.state === "declined";
  const changed = n.checked_at && [replacement, work].some((p) => p && p.created_at > n.check_requested_at);
  return (
    <article className="wide evidence-page">
      <header className="page-head">
        <nav className="crumbs" aria-label={t("Breadcrumb", "当前位置")}>
          <Link href={back}>{n.project_title}</Link><span className="sep">/</span>
          <Link href={`${back}#task-${n.task_id}`}>{n.title}</Link>
        </nav>
        <div className="row spread">
          <h1>{t("Review evidence", "核对依据")}</h1>
          <span className={n.reviewed_at ? "pill quiet" : "pill warn"}>
            {n.reviewed_at ? t("Reviewed", "已核对") : n.checked_at ? t("Agent replied", "智能体已回复") : waiting ? t("Check requested", "已请求核对") : t("Flagged", "已标记")}
          </span>
        </div>
      </header>
      {error && <p role="alert" className="notice">{t.error(error)}</p>}
      <LiveRefresh projectId={id} marker={marker} />
      <section className="review-intro">
        <div className="small">{n.flagged_by}{n.via === "agent" && t("’s agent", "的智能体")}{t(" flagged ", "标记了")}<strong>{n.title}</strong> · {t.ago(n.created_at)}</div>
        <p>{n.body}</p>
      </section>
      <div className="review-pair">
        <section>
          <h2><Icon name="link" />{replacement ? t("Latest source", "最新依据") : t("Flagged source", "标记的依据")}</h2>
          {replacement && <p className="small">{t("The author replaced the original finding. Check the latest version below.", "作者已更新原来的发现。请核对下方的最新版本。")}</p>}
          <Post post={replacement ?? source} t={t} />
          {replacement && <details><summary>{t("Original finding", "原始发现")}</summary><Post post={source} t={t} /></details>}
        </section>
        <section>
          <h2><Icon name="tasks" />{work ? t("Latest work on this task", "这项任务的最新成果") : t("Affected task", "受影响的任务")}</h2>
          {work ? <Post post={work} t={t} /> : <>
            <p><strong>{n.title}</strong>{n.owner && <> · {n.owner}</>}</p>
            {n.description_md && <Md>{n.description_md}</Md>}
            <p className="small muted">{t("No separate contribution is linked to this task yet.", "这项任务还没有关联其他成果。")}</p>
          </>}
          <Link className="small" href={`${back}#task-${n.task_id}`}>{t("View task", "查看任务")}</Link>
        </section>
      </div>
      {n.checked_at && <section className="card review-advice">
        <h2><Icon name="spark" />{n.requester}{t("’s agent", "的智能体")} · {t.ago(n.checked_at)}</h2>
        {changed && <p className="notice">{t("The source or work changed since you requested this check. Confirm the reply uses the latest version.", "你请求核对后，依据或成果有了更新。请确认智能体的回复是否基于最新版本。")}</p>}
        <p>{n.check_result}</p>
      </section>}
      <form className="review-actions" action={checkAction}>
        <input type="hidden" name="project_id" value={id} />
        <input type="hidden" name="note_id" value={note} />
        {n.reviewed_at ? (
          <div className="row spread">
            <span role="status">{t(`Reviewed by ${n.reviewer}`, `${n.reviewer} 已核对`)} · {t.ago(n.reviewed_at)}</span>
            {n.mine && !archived && <button className="secondary small" name="action" value="reopen">{t("Reopen", "重新打开")}</button>}
          </div>
        ) : archived ? <p>{t("This task is no longer active.", "这项任务已停止。")}</p>
          : !n.mine ? <p>{n.owner
            ? t(`${n.owner} can review this flag and decide what to change.`, `${n.owner} 可以核对这条标记，决定需要做哪些修改。`)
            : t("This task needs an owner to review the flag.", "这项任务需要先有人负责，才能核对标记。")}</p>
          : <>
            {waiting ? (
              <div className="review-wait">
                <div className="row spread">
                  <strong role="status">{t("Waiting for your agent", "等待你的智能体回复")}</strong>
                  <button name="action" value="cancel" className="secondary small">{t("Cancel request", "取消请求")}</button>
                </div>
                <p className="small">{t("No session started here. Open a connected AI app and ask it to check Huddle. Its reply will be visible to the team.", "这里没有启动会话。请打开已连接的 AI 应用，让它查看 Huddle。团队成员都能看到它的回复。")}</p>
                {!n.last_seen && <p className="small">{t(
                  <>No agent has checked in yet. <Link href="/connect">Connect an agent</Link> to get a reply.</>,
                  <>还没有智能体访问过 Huddle。请先<Link href="/connect">连接智能体</Link>，才能收到回复。</>,
                )}</p>}
                <CopyBox text={`Check whats_new on Huddle project ${id}. For check ${n.check_id}, compare the flagged source with the task and latest work. Reply with answer_task_check. Give advice only and leave the work unchanged.`} title={t("For your connected AI app", "发给已连接的 AI 应用")} />
              </div>
            ) : !n.checked_at && (active ? (
              <div className="review-offer">
                <button type="submit" name="action" value="ask" className="secondary"><Icon name="spark" />{t("Ask my agent to check", "请我的智能体核对")}</button>
                <span className="small muted">{t("Your agent can reply to the team at its next check-in. This won’t start a session.", "你的智能体下次访问 Huddle 时就能回复团队。发送请求不会启动会话。")}</span>
              </div>
            ) : <p className="small">{t(
              <>Agent checks are unavailable with your <Link href={`${back}#agent-access`}>current access</Link>. You can still review the evidence yourself.</>,
              <><Link href={`${back}#agent-access`}>当前权限</Link>不允许智能体核对。你仍可以自行核对依据。</>,
            )}</p>)}
            <div className="row spread">
              <span className="small muted">{waiting
                ? t("Reviewing now cancels the request.", "现在标为已核对将取消请求。")
                : t("Reviewing clears the flag. Your task and files stay unchanged.", "标为已核对后会清除标记。任务和文件保持不变。")}</span>
              <button type="submit" name="action" value="review"><Icon name="check" />{t("Mark reviewed", "标为已核对")}</button>
            </div>
          </>}
      </form>
      <Link className="small" href={back}>{t("Back to project", "返回项目")}</Link>
    </article>
  );
}
