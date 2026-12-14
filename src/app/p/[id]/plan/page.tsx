import Link from "next/link";
import { notFound } from "next/navigation";
import { Icon } from "@/components/Icon";
import { Md } from "@/components/Md";
import { lineDiff, withContext } from "@/lib/diff";
import { HuddleError } from "@/lib/errors";
import { requireHuman } from "@/lib/human";
import { getText } from "@/lib/language-server";
import { getProject, planHistory, planVersion } from "@/services/projects";
import { restorePlanAction } from "../../../actions";

type Params = { params: Promise<{ id: string }>; searchParams: Promise<{ v?: string; error?: string }> };

/** The plan's history, like a git log: every version, what changed, and a way back to any of them. */
export default async function PlanHistoryPage({ params, searchParams }: Params) {
  const t = await getText();
  const statusLabel: Record<string, string> = {
    approved: t("Current", "当前版本"), superseded: t("Earlier", "历史版本"), draft: t("Agent draft", "智能体草稿"),
    proposed: t("Proposed", "待确认"), rejected: t("Discarded", "已弃用"),
  };
  const title = t("Plan history", "计划历史版本");
  const firstVersion = t("First version", "初版");
  const agent = t("'s agent", "的智能体");
  const { id } = await params;
  const { v, error } = await searchParams;
  const human = await requireHuman(`/p/${id}/plan`);

  let view, history;
  try {
    [view, history] = await Promise.all([getProject(human.actor, id), planHistory(human.actor, id)]);
  } catch (e) {
    if (e instanceof HuddleError && (e.code === "not_member" || e.code === "invalid")) notFound();
    throw e;
  }
  const chosen = Number(v) || view.plan.version;
  let shown;
  try {
    shown = await planVersion(human.actor, id, chosen);
  } catch (e) {
    if (e instanceof HuddleError && e.code === "not_found") notFound();
    throw e;
  }
  const changes = withContext(lineDiff(shown.previous?.body_md ?? "", shown.body_md));
  const added = changes.filter((l) => l.kind === "add").length;
  const removed = changes.filter((l) => l.kind === "del").length;

  return (
    <div className="wide">
      <header className="page-head">
        <nav className="crumbs" aria-label={t("Breadcrumb", "当前位置")}>
          <Link href="/">{t("Home", "首页")}</Link><span className="sep">/</span>
          <Link href={`/p/${id}`}>{view.project.title}</Link><span className="sep">/</span><span>{title}</span>
        </nav>
        <h1>{title}</h1>
        <div className="meta">
          <span><Icon name="history" size={14} />{history.length} {t(history.length === 1 ? "version" : "versions", "个版本")}</span>
          <span>{t("Nothing is ever deleted; restoring makes a new version", "恢复后会生成新版本，所有历史版本都会保留。")}</span>
        </div>
      </header>
      {error && <div className="notice">{t.error(error)}</div>}

      <div className="project-layout">
        <div className="main-col">
          <section className="panel">
            <div className="panel-head">
              <h2><Icon name="plan" />{t("Version", "版本")} {shown.version}</h2>
              <span className={`pill ${shown.status === "approved" ? "" : "quiet"}`}>{statusLabel[shown.status]}</span>
            </div>
            <div className="panel-body">
              <p className="small muted" style={{ marginTop: 0 }}>
                {shown.change_summary ?? firstVersion} · {shown.author}{shown.authored_via === "agent" ? agent : ""} · {t.ago(shown.created_at)}
              </p>
              {shown.status !== "approved" && (
                <form action={restorePlanAction} style={{ marginBottom: 16 }}>
                  <input type="hidden" name="project_id" value={id} />
                  <input type="hidden" name="version" value={shown.version} />
                  <button type="submit" className="secondary small"><Icon name="history" size={14} />{t("Make this the plan again", "恢复此版本")}</button>
                </form>
              )}

              <h3 style={{ marginBottom: 8 }}>
                {shown.previous ? t(`Changes from v${shown.previous.version}`, `与 v${shown.previous.version} 相比`) : t("Everything (first version)", "初版全文")}
                <span className="small muted" style={{ fontWeight: 400 }}> · {t(`${added} added, ${removed} removed`, `新增 ${added} 行，删除 ${removed} 行`)}</span>
              </h3>
              {added + removed === 0 ? (
                <p className="muted small">{t("No changes to the text.", "正文没有改动。")}</p>
              ) : (
                <div className="diff" role="table" aria-label={t(`Changes in version ${shown.version}`, `版本 ${shown.version} 的改动`)}>
                  {changes.map((l, i) => l.kind === "skip"
                    ? <div key={i} className="diff-skip">{t(`${l.count} unchanged ${l.count === 1 ? "line" : "lines"}`, `${l.count} 行未改动`)}</div>
                    : <div key={i} className={`diff-${l.kind}`}><span aria-hidden>{l.kind === "add" ? "+" : l.kind === "del" ? "−" : " "}</span>{l.text || " "}</div>)}
                </div>
              )}

              <details style={{ marginTop: 16 }}>
                <summary>{t(`Read version ${shown.version} in full`, `查看版本 ${shown.version} 全文`)}</summary>
                <div className="plan" style={{ marginTop: 12, padding: 0 }}>
                  {(shown.body_md).trim() ? <Md embeds>{shown.body_md}</Md> : <p className="muted">{t("Empty.", "暂无内容。")}</p>}
                </div>
              </details>
            </div>
          </section>
        </div>

        <aside className="side-col">
          <section className="panel">
            <div className="panel-head"><h2><Icon name="history" />{t("Versions", "版本列表")}</h2></div>
            <div>
              <ol className="versions">
                {history.map((h) => (
                  <li key={h.version as number} className={h.version === shown.version ? "on" : ""}>
                    <Link href={`/p/${id}/plan?v=${h.version}`}>
                      <span className="version-tag">v{h.version}</span>{h.change_summary ?? firstVersion}
                      <span className="small muted">
                        {statusLabel[h.status as string]} · {h.author}{h.authored_via === "agent" ? agent : ""} · {t.ago(h.created_at)}
                      </span>
                    </Link>
                  </li>
                ))}
              </ol>
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}
