import { Icon } from "./Icon";
import { CopyBox } from "./CopyButton";
import { createTaskAction } from "@/app/actions";
import { getText } from "@/lib/language-server";

const OPEN = new Set(["proposed", "accepted", "in_progress", "waiting", "in_review"]);

/** The plan's first paragraph of prose, as plain text: what the project is about. */
export function planGist(body: string, max = 280): string {
  // Paragraphs of prose: runs of lines that aren't headings, lists, tables, quotes or code.
  const paras: string[][] = [[]];
  for (const line of body.split("\n")) {
    if (!line.trim() || /^\s*(#|\||[-*+] |\d+[.)] |>|```)/.test(line)) { if (paras.at(-1)!.length) paras.push([]); }
    else paras.at(-1)!.push(line.trim());
  }
  const para = paras.find((p) => p.length)?.join(" ") ?? "";
  const text = para.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`]/g, "").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

interface Props {
  canAskAgent: boolean;
  project: { id: string; title: string };
  planBody: string;
  members: { id: string; name: string; is_me: boolean }[];
  tasks: { title: string; state: string; owner_member_id: string | null }[];
}

/**
 * The first thing someone sees after joining a project that has already started,
 * while they have no tasks: what it's about, who owns what, and two ways to get a piece.
 * Added after a simulated late joiner landed on a page with nothing for him (free-play F9, Nov 15).
 */
export async function JoinedCard({ canAskAgent, project, planBody, members, tasks }: Props) {
  const t = await getText();
  const gist = planGist(planBody);
  const me = members.find((m) => m.is_me);
  const prompt = t(
    `Use the Huddle connector for my group project "${project.title}" (project id ${project.id}). ` +
    `I just joined and have no tasks yet. Read the plan and tasks with get_project, tell me in a few sentences what the project is ` +
    `and what's unowned or behind, then ask the team with request_human which piece I should take on, with two or three options.`,
    `请用 Huddle 连接器查看我的小组项目“${project.title}”（项目 ID ${project.id}）。我刚加入，还没有任务。` +
    `请用 get_project 读取计划和任务，用几句话告诉我项目要做什么、哪些任务还没人负责或进度落后。` +
    `然后用 request_human 询问团队我适合接手哪部分工作，并给出两三个选项。`,
  );
  return (
    <section className="panel draft joined" aria-labelledby="joined-title">
      <div className="panel-head"><h2 id="joined-title"><Icon name="spark" />{t("You've just joined", "欢迎加入项目")}</h2></div>
      <div className="panel-body">
        <p style={{ marginTop: 0 }}>
          <strong>{project.title}</strong>{gist && <>{t(": ", "：")}{gist}</>} <a href="#plan">{t("Read the plan", "查看计划")}</a>
        </p>
        <div className="for-you-group">
          <h3>{t("Who owns what", "团队分工")}</h3>
          <ul className="joined-owners">
            {members.map((m) => {
              const theirs = tasks.filter((t) => t.owner_member_id === m.id && OPEN.has(t.state)).map((t) => t.title);
              return (
                <li key={m.id}>
                  <strong>{m.is_me ? t("You", "你") : m.name}</strong>
                  {t(": ", "：")}{theirs.length ? theirs.join(" · ") : <span className="muted">{t("no tasks yet", "暂无任务")}</span>}
                </li>
              );
            })}
          </ul>
        </div>
        <div className="for-you-group">
          <h3>{t("Get a piece of the work", "认领一项任务")}</h3>
          {canAskAgent && <details>
            <summary>{t("Ask the team through your agent", "让你的智能体帮你问问团队")}</summary>
            <p className="small muted">{t("Paste this into your AI app. Your agent catches you up and puts the question in everyone's Needs you.",
              "把下面的提示词粘贴到你的 AI 应用中。智能体会帮你了解项目进展，并把问题发到每位成员的“待确认”里。")}</p>
            <CopyBox text={prompt} title={t("Prompt for your AI app", "发给 AI 应用的提示词")} />
          </details>}
          {me && (
            <form action={createTaskAction} className="row" style={{ marginTop: 8 }}>
              <input type="hidden" name="project_id" value={project.id} />
              <input type="hidden" name="owner" value={me.id} />
              <input name="title" required maxLength={200} placeholder={t("Name a piece you’ll take on", "写下你想负责的任务")}
                aria-label={t("A piece you'll take on", "你想负责的任务")} style={{ flex: 1, minWidth: 200 }} />
              <button type="submit" className="secondary">{t("Add it as my task", "添加到我的任务")}</button>
            </form>
          )}
        </div>
      </div>
    </section>
  );
}
