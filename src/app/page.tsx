import type { Translate } from "@/lib/language";
import { getText } from "@/lib/language-server";
import Link from "next/link";
import { hueFor, initials } from "@/components/Avatar";
import { Icon, type IconName } from "@/components/Icon";
import { GoogleSignIn } from "@/components/GoogleSignIn";
import { getHuman } from "@/lib/human";
import { listProjects } from "@/services/projects";
import { createProjectAction } from "./actions";
import { Dictation } from "@/components/Dictation";
import { ProjectExample } from "@/components/ProjectExample";
import watch from "./watch/watch.module.css";

function FirstSteps({ t }: { t: Translate }) {
  const steps: { icon: IconName; title: string; text: string }[] = [
    { icon: "file", title: t("Start with the assignment", "先看作业要求"), text: t("Add the brief and your instructor’s AI rules. Invite teammates with a link.", "添加作业说明和老师对 AI 使用的要求。把邀请链接发给队友。") },
    { icon: "tasks", title: t("Split up the work", "分工协作"), text: t("Write one plan and give each task an owner. Everyone can work at the same time.", "共同制定计划，为每项任务指定负责人，大家可以同时开工。") },
    { icon: "message", title: t("Check what changed", "核对变化"), text: t("See the source beside your work. Ask your AI agent for a second look, then decide what to change.", "对照原始资料检查自己的成果。也可以请你的 AI 智能体帮忙复核，最后由你决定怎么改。") },
  ];
  return (
    <ol className="first-steps">
      {steps.map((step) => (
        <li key={step.icon}>
          <span><Icon name={step.icon} size={21} /></span>
          <strong>{step.title}</strong>
          <p>{step.text}</p>
        </li>
      ))}
    </ol>
  );
}

export default async function Home({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const t = await getText();
  const { error } = await searchParams;
  const human = await getHuman();
  if (!human) return <Landing t={t} />;

  const projects = await listProjects(human.actor);
  const isNew = projects.length === 0;
  const first = human.name.trim().split(/\s+/)[0] || human.name;
  return (
    <div className={isNew ? "home first-project" : "home"}>
      <header className="page-head">
        <h1 className="greeting">{isNew ? t("Welcome, ", "欢迎你，") : t("Welcome back, ", "欢迎回来，")}{first}</h1>
        <p className="lede">{isNew
          ? t("Start a workspace for your group assignment. You can connect an AI agent later if your course allows it.", "为小组作业创建一个项目。如果课程允许，你可以稍后连接 AI 智能体。")
          : t("Open a project to see your tasks, team decisions and the latest contributions.", "打开项目，查看你的任务、小组决定和最新成果。")}</p>
      </header>
      {error && <div className="notice">{t.error(error)}</div>}

      {!isNew && <div className="section-title"><h2>{t("Projects", "项目")}</h2><span className="count">{projects.length}</span></div>}
      <div className="project-grid">
        {projects.map((p) => {
          const open = Number(p.my_open_tasks);
          const members = Number(p.members);
          const decisions = Number(p.decisions_for_me);
          return (
            <Link key={p.id} href={`/p/${p.id}`} className="project-card">
              <span className="tile" style={{ "--hue": hueFor(p.title) } as React.CSSProperties} aria-hidden>
                {initials(p.title).slice(0, 1)}
              </span>
              <strong>{p.title}</strong>
              <span className="stats">
                <span><Icon name="users" />{t(`${members} ${members === 1 ? "member" : "members"}`, `${members} 名成员`)}</span>
                <span className={open ? "due" : undefined}><Icon name="tasks" />{t(`${open} ${open === 1 ? "task" : "tasks"} for you`, `你有 ${open} 项任务`)}</span>
                {decisions > 0 && (
                  <span className="due">{t(`${decisions} ${decisions === 1 ? "decision needs" : "decisions need"} you`, `${decisions} 项待你决定`)}</span>
                )}
              </span>
            </Link>
          );
        })}
        <form action={createProjectAction} className="new-project-card" id="new">
          <input type="hidden" name="template" value={t("en", "zh")} />
          {isNew && <img className="flight" src="/flight.svg" alt="" />}
          <div className="row spread">
            <label htmlFor="new-title">{isNew ? t("Name your first project", "给第一个项目起个名字") : t("Start a project", "新建项目")}</label>
            <Dictation targetId="new-title" />
          </div>
          <div className="new-project-input">
            <input id="new-title" name="title" placeholder={t("e.g. City Planning 101 report", "例如：城市规划课程报告")} required maxLength={200} />
            <button type="submit">{isNew ? t("Create project", "创建项目") : t("Create", "创建")} <Icon name="arrow" /></button>
          </div>
        </form>
      </div>
      {isNew && (
        <>
          <p className="invite-tip"><Icon name="link" />{t("Already invited? Open the link your teammate sent you.", "已收到邀请？打开队友发给你的链接即可。")}</p>
          <FirstSteps t={t} />
        </>
      )}
    </div>
  );
}

function Landing({ t }: { t: Translate }) {
  return (
    <div className="landing">
      <section className="hero">
        <div className="hero-copy">
          <p className="eyebrow">{t("For college teams", "为大学生小组协作而生")}</p>
          <h1>{t("Group projects,", "小组作业，")}<br /><em>{t("in sync.", "步调一致。")}</em></h1>
          <p className="hero-intro">
            {t("Huddle is a shared workspace for your team and the AI agents you already use. Share a plan, split up tasks and post updates once so you don’t have to explain every change in every chat.",
              "Huddle 是你、队友和你们常用的 AI 智能体共用的项目空间。在这里一起定计划、分任务。有变化，发一次就够了，不用在每个聊天窗口里重复解释。")}
          </p>
          <div className={watch.actions}>
            <GoogleSignIn />
            <Link className={watch.watchLink} href="/watch" prefetch={false}>
              {t("Watch the film · 24s", "观看短片 · 24 秒")}
            </Link>
          </div>
          <p className="hero-note">{t("Start a project with your Google account. No AI subscription needed.", "用 Google 账号就能创建项目，无需订阅 AI 服务。")}</p>
        </div>
        <ProjectExample />
      </section>
      <FirstSteps t={t} />
    </div>
  );
}
