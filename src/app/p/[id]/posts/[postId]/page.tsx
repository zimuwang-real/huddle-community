import Link from "next/link";
import { notFound } from "next/navigation";
import { UsePost } from "@/components/UsePost";
import { Post } from "@/components/WorkPost";
import { HuddleError } from "@/lib/errors";
import { requireHuman } from "@/lib/human";
import { getText } from "@/lib/language-server";
import { forYou } from "@/services/for-you";
import { getContribution } from "@/services/handoff";
import { uuid } from "@/services/schemas";
import type { WorkPost } from "@/services/task-work";

type Contribution = Awaited<ReturnType<typeof getContribution>> & {
  id: string; project_id: string; author: string; author_via: string; created_at: Date;
  summary: string; plan_version_used: number; details_md: string; evidence: WorkPost["evidence"];
  next_step: string | null; uncertainty: string | null; rationale: string | null;
  source_contribution_id?: string;
};

function missing(error: unknown): never {
  if (error instanceof HuddleError && ["not_found", "not_member"].includes(error.code)) notFound();
  throw error;
}

export default async function PostPage({ params }: { params: Promise<{ id: string; postId: string }> }) {
  const { id, postId } = await params;
  if (!uuid.safeParse(id).success || !uuid.safeParse(postId).success) notFound();
  const back = `/p/${id}`;
  const { actor } = await requireHuman(`${back}/posts/${postId}`);
  // getContribution enforces membership through RLS. Also bind the post to this URL's project.
  const c = await getContribution(actor, postId).catch(missing) as Contribution;
  if (c.project_id !== id.toLowerCase()) notFound();
  const tasks = c.replaced_by ? [] : (await forYou(actor, id, null).catch(missing)).tasks
    .filter(task => task.state !== "proposed");
  const t = await getText();
  // Only pass shared fields to the renderer. The service also returns the viewer's private replies.
  const post: WorkPost = {
    id: c.id, author: c.author, byAgent: c.author_via === "agent", createdAt: c.created_at.toISOString(),
    taskTitle: null, summary: c.summary, planVersion: c.plan_version_used, details: c.details_md,
    rationale: c.rationale, evidence: c.evidence, uncertainty: c.uncertainty, nextStep: c.next_step,
    sourceId: c.source_contribution_id ?? null,
  };

  return (
    <article className="task-page">
      <header className="page-head">
        <nav className="crumbs" aria-label={t("Breadcrumb", "当前位置")}>
          <Link href={back}>{t("Project", "项目")}</Link><span className="sep">/</span>
          <Link href={`${back}#work`}>{t("Contributions", "成果")}</Link>
        </nav>
        <div className="row spread">
          <h1>{t("Shared work", "成果详情")}</h1>
          {!c.replaced_by && <UsePost tasks={tasks} project={id} source={post.id} t={t} />}
        </div>
      </header>
      {c.replaced_by && <p className="notice">
        {t("The author corrected this post. You’re reading an earlier version.", "作者已更正这项成果。你正在查看旧版。")}{" "}
        <Link href={`${back}/posts/${c.replaced_by}`}>{t("View the correction", "查看更正版")}</Link>
      </p>}
      <div className="panel">
        <div className="panel-body">
          <Post projectId={id} post={post} t={t} version={c.current_plan_version} expanded />
        </div>
      </div>
    </article>
  );
}
