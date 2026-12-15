import Link from "next/link";
import { Md } from "@/components/Md";
import type { Translate } from "@/lib/language";
import { isEvidenceLink } from "@/services/schemas";
import type { WorkPost } from "@/services/task-work";

export function Post({ post, t, version, projectId, expanded = false }: {
  projectId: string; expanded?: boolean; post: WorkPost; t: Translate; version: number;
}) {
  return (
    <div className="review-post">
      <p className="small muted">{post.author}{post.byAgent && t("’s agent", "的智能体")} · {t.ago(post.createdAt)}
        {post.taskTitle && <> · {post.taskTitle}</>}</p>
      {post.planVersion < version && <p className="pill warn">
        {t(`Based on plan v${post.planVersion} · now v${version}`, `基于计划 v${post.planVersion} · 当前为 v${version}`)}
      </p>}
      <p><strong>{post.summary}</strong></p>
      {post.nextStep && <p className="work-next">{post.nextStep}</p>}
      {post.uncertainty && <p className="small">{t("Still uncertain", "尚不确定")} · {post.uncertainty}</p>}
      {post.sourceId && <Link className="small" href={`/p/${projectId}/posts/${post.sourceId}`} target="_blank" rel="noopener">
        {t("View source post", "查看引用的成果")} ↗
      </Link>}
      {post.evidence.map((ev, i) => (
        <div key={i} className="review-source small">
          <div>
            {ev.url && isEvidenceLink(ev.url)
              ? <a href={ev.url} target="_blank" rel="noreferrer nofollow">{ev.title} ↗</a>
              : <strong>{ev.title}</strong>}
            {!ev.url && !ev.note && <span className="muted"> · {t("Reference only · no file attached", "仅有来源名称，未附文件")}</span>}
            {ev.note && <div>{ev.note}</div>}
          </div>
        </div>
      ))}
      {(post.details || post.rationale) && (
        <details open={expanded}>
          <summary>{t("Full work and reasoning", "查看完整成果与思路")}</summary>
          {post.details && <Md>{post.details}</Md>}
          {post.rationale && <p>{post.rationale}</p>}
        </details>
      )}
    </div>
  );
}
