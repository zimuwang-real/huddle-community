import { withActor, type Actor } from "@/lib/db";
import { HuddleError } from "@/lib/errors";
import { myMemberId } from "./projects";
import { uuid } from "./schemas";

export interface WorkSummary {
  id: string;
  author: string;
  byAgent: boolean;
  taskTitle: string | null;
  summary: string;
  planVersion: number;
  createdAt: string;
}

export interface WorkPost extends WorkSummary {
  details: string;
  sourceId: string | null;
  rationale: string | null;
  uncertainty: string | null;
  evidence: { title: string; url?: string; note?: string }[];
  nextStep: string | null;
}

export interface TaskWork {
  task: { title: string; state: string; description: string | null };
  latest: WorkPost | null;
  source: WorkPost | null;
  recent: WorkSummary[];
}

/** The new owner can pick up a draft even after it falls off the project timeline. */
export async function getTaskWork(
  actor: Actor, projectId: string, taskId: string, sourceId?: string,
): Promise<TaskWork> {
  if (actor.via !== "human") throw new HuddleError("not_member", "Only the person who owns this task can open it.");
  if (!uuid.safeParse(projectId).success || !uuid.safeParse(taskId).success ||
      (sourceId !== undefined && !uuid.safeParse(sourceId).success)) {
    throw new HuddleError("not_found", "Task or contribution not found.");
  }
  return withActor(actor, async (tx) => {
    const me = await myMemberId(tx, projectId);
    // Read ownership and all versions in one snapshot. UNION stops a malformed
    // cycle, and only a contribution with no further correction can be selected.
    const [work] = await tx<TaskWork[]>`
      with recursive replacements as (
        select distinct on (data->>'replaces') data->>'replaces' as original, subject_id as correction
        from events where project_id = ${projectId} and type = 'contribution_replaces'
        order by data->>'replaces', id desc
      ), revisions(id) as (
        select id from updates where project_id = ${projectId} and kind = 'contribution'
          and id = ${sourceId ?? null}::uuid
        union
        select u.id from revisions r join replacements e on e.original = r.id::text
        join updates u on u.id = e.correction and u.project_id = ${projectId} and u.kind = 'contribution'
      ), available as (
        select u.id, u.task_id, u.author_member_id, u.created_at from updates u
        where u.project_id = ${projectId} and u.kind = 'contribution'
          and not exists (select from replacements e where e.original = u.id::text)
      ), latest as (
        select id from available where task_id = ${taskId}
        order by created_at desc, id desc limit 1
      ), source as (
        select id from available where ${sourceId
          ? tx`id in (select id from revisions)`
          : tx`author_member_id <> ${me} and task_id is distinct from ${taskId}::uuid`}
        order by created_at desc, id desc limit 1
      ), choices as (
        select id from available where author_member_id <> ${me}
          and id not in (select id from latest union all select id from source)
        order by created_at desc, id desc limit 5
      ), selected as (
        select id, 'latest' as slot from latest
        union all select id, 'source' from source
        union all select id, 'recent' from choices
      ), posts as (
        select s.slot, u.created_at, u.id, jsonb_build_object(
          'id', u.id, 'author', member_label(u.author_member_id, true), 'byAgent', u.author_via = 'agent',
          'taskTitle', t.title, 'summary', coalesce(u.summary, ''), 'planVersion', u.plan_version,
          'createdAt', to_char(u.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        ) || case when s.slot = 'recent' then '{}'::jsonb else jsonb_build_object(
          'sourceId', (select e.data->>'source_contribution_id' from events e where e.project_id = u.project_id
            and e.type = 'contribution_posted' and e.subject_id = u.id order by e.id desc limit 1),
          'details', u.body_md, 'rationale', u.rationale, 'uncertainty', u.uncertainty,
          'evidence', u.evidence, 'nextStep', u.next_step
        ) end as post
        from selected s join updates u on u.id = s.id and u.project_id = ${projectId}
        left join tasks t on t.id = u.task_id and t.project_id = u.project_id
      )
      select jsonb_build_object('title', title, 'state', state, 'description', nullif(description_md, '')) as task,
        (select post from posts where slot = 'latest') as latest,
        (select post from posts where slot = 'source') as source,
        coalesce((select jsonb_agg(post order by created_at desc, id desc) from posts where slot = 'recent'), '[]') as recent
      from tasks where project_id = ${projectId} and id = ${taskId} and owner_member_id = ${me}
        and state in ('accepted', 'in_progress', 'waiting', 'in_review')`;
    if (!work) throw new HuddleError("not_found", "Task not found.");
    if (sourceId && !work.source) throw new HuddleError("not_found", "Contribution not found.");
    if (work.source?.id === work.latest?.id) work.source = null;
    return work;
  });
}
