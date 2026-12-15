import { withActor, type Actor, type Tx } from "@/lib/db";
import { HuddleError } from "@/lib/errors";
import { stripHtmlComments } from "@/lib/markdown";
import { checkWriteLimit } from "./limits";
import { uuid } from "./schemas";

export type CheckAction = "ask" | "cancel" | "review" | "reopen";

// Resolve the source chain and work in one snapshot for both the browser and
// the connector. A correction tagged to this task must not displace its draft.
const evidenceIds = (tx: Tx) => tx`lateral (
  with recursive revisions(id, path) as (
    select n.source_contribution_id, array[n.source_contribution_id]
    union all
    select next.subject_id, r.path || next.subject_id from revisions r cross join lateral (
      select e.subject_id from events e where e.project_id = n.project_id
        and e.type = 'contribution_replaces' and e.data->>'replaces' = r.id::text
      order by e.id desc limit 1
    ) next where not next.subject_id = any(r.path)
  )
  select (select id from revisions order by cardinality(path) desc limit 1) as latest_source_id,
    (select w.id from updates w
     where w.project_id = n.project_id and w.task_id = n.task_id and w.kind = 'contribution'
       and not exists (select 1 from revisions where id = w.id)
       and not exists (
         select 1 from events e where e.project_id = n.project_id and e.type = 'contribution_replaces'
           and e.data->>'replaces' = w.id::text)
     order by w.created_at desc, w.id desc limit 1) as work_id
) evidence`;

/** Explicit requests survive mark_read and ordinary event pagination. */
export async function listPendingChecks(tx: Tx, projectId: string, me: string) {
  return tx<{
    check_id: string; note_id: string; task_id: string; title: string; note: string;
    source_contribution_id: string; latest_work_id: string | null; requested_at: Date;
  }[]>`
    select n.check_id, n.id as note_id, n.task_id, t.title, n.body as note,
           n.source_contribution_id, evidence.work_id as latest_work_id, n.check_requested_at as requested_at
    from task_notes n join tasks t on t.id = n.task_id
    cross join ${evidenceIds(tx)}
    where n.project_id = ${projectId} and n.check_requested_by = ${me}
      and n.check_id is not null and n.checked_at is null and n.reviewed_at is null
      and n.check_requested_by = my_member_id(n.project_id) and t.owner_member_id = ${me}
      and t.state not in ('cancelled', 'declined') and effective_agent_mode(${projectId}) = 'active'
    order by n.check_requested_at, n.id limit 20`;
}

export async function manageTaskCheck(actor: Actor, projectId: string, noteId: string, action: CheckAction) {
  if (actor.via !== "human") throw new HuddleError("forbidden", "Only the person who owns the task can manage a check.");
  await withActor(actor, async (tx) => {
    const [note] = await tx`select id from task_notes where project_id = ${projectId}
      and id = ${noteId} and source_contribution_id is not null`;
    if (!note) throw new HuddleError("not_found", "No such evidence in this project.");
    // A person must always be able to cancel a pending request.
    if (action !== "cancel") await checkWriteLimit(tx);
    await tx`select manage_task_check(${noteId}, ${action})`;
  });
}

export async function answerTaskCheck(actor: Actor, checkId: string, result: string) {
  if (actor.via !== "agent") throw new HuddleError("forbidden", "Only the requested agent can respond.");
  const advice = stripHtmlComments(result).trim();
  if (!advice || advice.length > 2000) throw new HuddleError("invalid", "Write a visible answer of up to 2,000 characters.");
  return withActor(actor, async (tx) => {
    await checkWriteLimit(tx);
    await tx`select answer_task_check(${checkId}, ${advice})`;
    return {
      answered: true, check_id: checkId,
      next: "Your advice is visible to the team. Your person reviews it. No task or file was changed.",
    };
  });
}

export interface EvidencePost {
  id: string; author: string; author_via: string; created_at: Date; summary: string;
  body_md: string; plan_version: number; uncertainty: string | null; rationale: string | null;
  evidence: { title: string; url?: string; note?: string }[];
}

/** Resolve a flag independently of the current timeline page, including when its source was corrected. */
export async function taskEvidence(actor: Actor, projectId: string, noteId: string) {
  if (!uuid.safeParse(projectId).success || !uuid.safeParse(noteId).success) return null;
  return withActor(actor, async (tx) => {
    const [n] = await tx`
      select n.id, n.body, n.created_at, n.task_id, n.source_contribution_id, n.via,
             n.check_id, n.check_requested_at, n.checked_at, n.check_result, n.reviewed_at,
             member_label(n.member_id, true) as flagged_by, member_label(n.reviewed_by, true) as reviewer,
             member_label(n.check_requested_by, true) as requester, t.title, t.state, t.description_md,
             t.owner_member_id = my_member_id(n.project_id) as mine, member_label(t.owner_member_id, true) as owner,
             p.title as project_title, p.agent_limit, effective_agent_mode(p.id) as mode,
             (select s.last_seen_at from project_agent_status(p.id) s where s.member_id = t.owner_member_id) as last_seen,
             evidence.work_id, evidence.latest_source_id
      from task_notes n join tasks t on t.id = n.task_id join projects p on p.id = n.project_id
      cross join ${evidenceIds(tx)}
      where n.id = ${noteId} and p.id = ${projectId} and n.source_contribution_id is not null`;
    if (!n) return null;
    // Keep the exact original and the most recent correction, even if
    // several versions arrived between visits.
    const posts = await tx<EvidencePost[]>`
      select u.id, member_label(u.author_member_id, true) as author, u.author_via, u.created_at,
             u.summary, u.body_md, u.plan_version, u.rationale, u.uncertainty, u.evidence
      from updates u where u.project_id = ${projectId} and u.kind = 'contribution'
        and u.id in (${n.source_contribution_id}, ${n.latest_source_id}, ${n.work_id})`;
    const source = posts.find(p => p.id === n.source_contribution_id);
    if (!source) return null;
    const replacement = posts.find(p => p.id === n.latest_source_id && p.id !== source.id);
    return { note: n, source, replacement, work: posts.find(p => p.id === n.work_id) };
  });
}
