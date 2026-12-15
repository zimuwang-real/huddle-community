import Link from "next/link";
import { notFound } from "next/navigation";
import { Icon } from "@/components/Icon";
import { requireHuman } from "@/lib/human";
import { getText } from "@/lib/language-server";
import { getContextItem } from "@/services/setup";

type Params = { params: Promise<{ id: string; item: string }> };

export default async function ContextPage({ params }: Params) {
  const { id, item } = await params;
  const human = await requireHuman(`/p/${id}/context/${item}`);
  const saved = await getContextItem(human.actor, id, item);
  if (!saved) notFound();

  const t = await getText();
  const back = `/p/${id}#context`;
  return (
    <article style={{ overflowWrap: "anywhere" }}>
      <header className="page-head">
        <nav className="crumbs" aria-label={t("Breadcrumb", "当前位置")}>
          <Link href="/">{t("Home", "首页")}</Link><span className="sep">/</span>
          <Link href={back}>{saved.project_title}</Link><span className="sep">/</span>
          <span>{t("Course requirements", "课程要求")}</span>
        </nav>
        <h1>{saved.title}</h1>
        <div className="meta">
          <span><Icon name="file" size={14} />{saved.file_name ? t(`Text from ${saved.file_name}`, `来自 ${saved.file_name} 的文本`) : t("Pasted text", "粘贴的文本")}</span>
          <span>{t(`Added by ${saved.added_by}`, `由 ${saved.added_by} 添加`)} · {t.ago(saved.created_at)}</span>
        </div>
      </header>
      <div className="card" style={{ whiteSpace: "pre-wrap" }}>{saved.content}</div>
      <Link className="button secondary small" href={back}>{t("Back to project", "返回项目")}</Link>
    </article>
  );
}
