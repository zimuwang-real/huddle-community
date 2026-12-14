import { withActor, type Actor } from "@/lib/db";
import { stripHtmlComments } from "@/lib/markdown";
import { HuddleError } from "@/lib/errors";
import { MAX_CONTEXT_CHARS } from "@/lib/extract";
import { assertAgentMayWrite } from "./agents";
import { linkPlanningReply } from "./wakeups";
import { checkWriteLimit } from "./limits";
import { currentPlanVersion, myMemberId, setTaskState } from "./projects";
import { uuid, type DraftPlanInput, type SuggestTasksInput } from "./schemas";

// Setting a project up: course context and preferences from people, a draft
// plan and suggested tasks from agents, and confirmation from people.

// ---------- course requirements and project context ----------

export async function addContext(actor: Actor, projectId: string,
                                 item: { title: string; content: string; fileName?: string }) {
  if (actor.via !== "human") throw new HuddleError("forbidden", "Only people add course requirements and context, on the project page.");
  const title = stripHtmlComments(item.title).trim() || item.fileName?.trim() || "";
  const content = stripHtmlComments(item.content).trim();
  if (!title || title.length > 200) throw new HuddleError("invalid", "Give it a title (up to 200 characters).");
  if (!content) throw new HuddleError("invalid", "Paste some text or choose a file.");
  if (content.length > MAX_CONTEXT_CHARS) {
    throw new HuddleError("invalid", `That's ${content.length.toLocaleString("en-US")} characters; the limit is ${MAX_CONTEXT_CHARS.toLocaleString("en-US")}. Split it or keep the relevant part.`);
  }
  return withActor(actor, async (tx) => {
    const me = await myMemberId(tx, projectId);
    await checkWriteLimit(tx);
    const [row] = await tx`
      insert into project_context (project_id, title, source, file_name, content, added_by, added_via)
      values (${projectId}, ${title}, ${item.fileName ? "file" : "text"}, ${item.fileName ?? null}, ${content}, ${me}, 'human')
      returning id`;
    await tx`insert into events (project_id, actor_member_id, actor_via, type, subject_id, data)
             values (${projectId}, ${me}, 'human', 'context_added', ${row.id}, ${tx.json({ title })})`;
    return row.id as string;
  });
}

/** Hides an item from the context. It stays in the database (no deletes by members). */
export async function removeContext(actor: Actor, contextId: string) {
  if (actor.via !== "human") throw new HuddleError("forbidden", "Only people remove context, on the project page.");
  return withActor(actor, async (tx) => {
    const [item] = await tx`select project_id, title from project_context where id = ${contextId} and removed_at is null`;
    if (!item) throw new HuddleError("not_found", "That item was already removed.");
    const me = await myMemberId(tx, item.project_id);
    await checkWriteLimit(tx);
    await tx`update project_context set removed_at = now(), removed_by = ${me} where id = ${contextId}`;
    await tx`insert into events (project_id, actor_member_id, actor_via, type, subject_id, data)
             values (${item.project_id}, ${me}, 'human', 'context_removed', ${contextId}, ${tx.json({ title: item.title })})`;
    return item.project_id as string;
  });
}

/** Read only the requested text. RLS hides other teams and removed items stay hidden even by direct link. */
export async function getContextItem(actor: Actor, projectId: string, itemId: string) {
  if (!uuid.safeParse(projectId).success || !uuid.safeParse(itemId).success) return null;
  return withActor(actor, async (tx) => {
    const [item] = await tx`
      select c.title, c.file_name, c.content, c.created_at, member_label(c.added_by, true) as added_by,
             p.title as project_title
      from project_context c join projects p on p.id = c.project_id
      where c.project_id = ${projectId} and c.id = ${itemId} and c.removed_at is null`;
    return item ?? null;
  });
}

/** The project's context items, oldest first; with `content` for agents that need the full text. */
export async function listContext(actor: Actor, projectId: string, { content = false } = {}) {
  return withActor(actor, async (tx) => {
    await myMemberId(tx, projectId);
    return tx`
      select c.id, c.title, c.source, c.file_name, char_length(c.content) as characters,
             ${content ? tx`c.content,` : tx``} member_label(m.id, true) as added_by, c.created_at
      from project_context c
      join project_members m on m.id = c.added_by join profiles pr on pr.id = m.user_id
      where c.project_id = ${projectId} and c.removed_at is null
      order by c.created_at limit 50`;
  });
}

// ---------- preferences ----------

export async function savePreferences(actor: Actor, projectId: string,
                                      p: { moreOf: string; lessOf: string; notes: string }) {
  if (actor.via !== "human") throw new HuddleError("forbidden", "Only you, signed in on the page, can change your preferences.");
  const moreOf = p.moreOf.trim(), lessOf = p.lessOf.trim(), notes = p.notes.trim();
  if (moreOf.length > 500 || lessOf.length > 500) throw new HuddleError("invalid", "Keep each preference under 500 characters.");
  if (notes.length > 1000) throw new HuddleError("invalid", "Keep the notes under 1,000 characters.");
  return withActor(actor, async (tx) => {
    const me = await myMemberId(tx, projectId);
    await checkWriteLimit(tx);
    await tx`
      insert into member_preferences (member_id, project_id, more_of, less_of, notes)
      values (${me}, ${projectId}, ${moreOf}, ${lessOf}, ${notes})
      on conflict (member_id) do update set more_of = excluded.more_of, less_of = excluded.less_of,
        notes = excluded.notes, updated_at = now()`;
    await tx`insert into events (project_id, actor_member_id, actor_via, type, data)
             values (${projectId}, ${me}, 'human', 'preferences_changed', '{}')`;
  });
}

// ---------- the plan: an agent drafts, a person confirms ----------

export async function draftPlan(actor: Actor, input: DraftPlanInput) {
  return withActor(actor, async (tx) => {
    await myMemberId(tx, input.project_id);
    await assertAgentMayWrite(tx, actor, input.project_id);
    await linkPlanningReply(tx, input.planning_ref);
    await checkWriteLimit(tx);
    const [row] = await tx`select draft_plan(${input.project_id}, ${input.body_md}, ${input.summary ?? ""}) as version`;
    return {
      draft_version: row.version as number,
      status: "draft",
      next: "Tell your human the draft is on the Huddle project page. They can edit it there and confirm it; it isn't the plan until they do.",
    };
  });
}

export async function confirmPlan(actor: Actor, projectId: string, draft: number, body: string, summary: string) {
  body = stripHtmlComments(body);
  summary = stripHtmlComments(summary);
  if (!body.trim()) throw new HuddleError("invalid", "The plan can't be empty.");
  if (body.length > 50000) throw new HuddleError("invalid", "The plan is too long (50,000 characters max).");
  return withActor(actor, async (tx) => {
    await checkWriteLimit(tx);
    const [row] = await tx`select confirm_plan(${projectId}, ${draft}, ${body}, ${summary}) as version`;
    return row.version as number;
  });
}

export async function discardPlanDraft(actor: Actor, projectId: string, draft: number) {
  return withActor(actor, async (tx) => {
    await checkWriteLimit(tx);
    await tx`select discard_plan_draft(${projectId}, ${draft})`;
  });
}

// ---------- who does what: an agent suggests, people decide ----------

export async function suggestTasks(actor: Actor, input: SuggestTasksInput) {
  if (actor.via !== "agent") throw new HuddleError("forbidden", "People add tasks directly; suggestions come from agents.");
  return withActor(actor, async (tx) => {
    const me = await myMemberId(tx, input.project_id);
    await assertAgentMayWrite(tx, actor, input.project_id);
    await linkPlanningReply(tx, input.planning_ref);
    await checkWriteLimit(tx);
    const version = await currentPlanVersion(tx, input.project_id);
    const owners = [...new Set(input.tasks.map((t) => t.owner_member_id).filter(Boolean))] as string[];
    if (owners.length) {
      const found = await tx`select id from project_members where project_id = ${input.project_id} and id = any(${owners}::uuid[])`;
      if (found.length !== owners.length) throw new HuddleError("invalid", "An owner_member_id isn't a member of this project. Use the member ids from get_project.");
    }
    const ids: string[] = [];
    for (const t of input.tasks) {
      const [row] = await tx`
        insert into tasks (project_id, title, description_md, owner_member_id, state, plan_version,
                           created_by_member, created_via, created_at)
        values (${input.project_id}, ${t.title.trim()}, ${t.description ?? ""}, ${t.owner_member_id ?? null},
                'proposed', ${version}, ${me}, 'agent', clock_timestamp())
        returning id`;
      ids.push(row.id as string);
    }
    await tx`insert into events (project_id, actor_member_id, actor_via, type, data)
             values (${input.project_id}, ${me}, 'agent', 'tasks_suggested', ${tx.json({ count: ids.length })})`;
    return {
      task_ids: ids,
      status: "proposed",
      next: "Tell your human the suggestions are on the Huddle project page under \"Who's doing what\". Each person accepts or declines the ones for them; unassigned ones anyone can take.",
    };
  });
}

export interface TaskDecision { taskId: string; keep: boolean; title: string; description: string; ownerMemberId?: string }

/**
 * A person accepts (as edited) or declines suggested tasks in one go.
 * Each person decides only the suggestions meant for them, or for nobody yet:
 * a suggestion for a teammate waits for that teammate (free-play test F1, Nov 15).
 * Keeping a suggestion with a teammate as its owner passes it to them, still as a suggestion.
 */
export async function reviewSuggestedTasks(actor: Actor, projectId: string, decisions: TaskDecision[]) {
  if (actor.via !== "human") throw new HuddleError("forbidden", "Only people accept or decline suggested tasks, on the project page.");
  if (!decisions.length) throw new HuddleError("invalid", "Choose Accept or Decline for a task first.");
  decisions = decisions.map((d) => ({ ...d, title: stripHtmlComments(d.title), description: stripHtmlComments(d.description) }));
  for (const d of decisions) {
    if (d.keep && (!d.title.trim() || d.title.trim().length > 200)) throw new HuddleError("invalid", "Each task you keep needs a title (up to 200 characters).");
    if (d.description.length > 20000) throw new HuddleError("invalid", "A task's details are too long.");
  }
  return withActor(actor, async (tx) => {
    const me = await myMemberId(tx, projectId);
    await checkWriteLimit(tx);
    const owners = [...new Set(decisions.map((d) => d.ownerMemberId).filter(Boolean))] as string[];
    if (owners.length) {
      const found = await tx`select id from project_members where project_id = ${projectId} and id = any(${owners}::uuid[])`;
      if (found.length !== owners.length) throw new HuddleError("invalid", "That owner isn't a member of this project.");
    }
    let accepted = 0, declined = 0, passed = 0;
    for (const d of decisions) {
      const [task] = await tx`
        select t.title, t.owner_member_id, member_name(m.id) as owner_name
        from tasks t left join project_members m on m.id = t.owner_member_id left join profiles pr on pr.id = m.user_id
        where t.id = ${d.taskId} and t.project_id = ${projectId} and t.created_via = 'agent'
          and t.state = 'proposed' and t.reviewed_by is null`;
      if (!task) throw new HuddleError("conflict", "Someone reviewed these suggestions at the same time. Reload and try again.");
      if (task.owner_member_id && task.owner_member_id !== me) {
        throw new HuddleError("forbidden", `"${task.title}" is suggested for ${task.owner_name}; only ${task.owner_name} can accept or decline it.`);
      }
      const owner = d.ownerMemberId || null;
      // Accepted only by its own owner; passed to a teammate, it stays a suggestion waiting for them.
      const passing = d.keep && owner !== null && owner !== me;
      const state = d.keep ? (owner === me ? "accepted" : "proposed") : "declined";
      const updated = d.keep
        ? await tx`update tasks set title = ${d.title.trim()}, description_md = ${d.description.trim()},
                     owner_member_id = ${owner}, state = ${state}::task_state,
                     reviewed_by = ${passing ? null : me}, updated_at = now()
                   where id = ${d.taskId} and state = 'proposed' and reviewed_by is null returning id`
        : await tx`update tasks set state = 'declined', reviewed_by = ${me}, updated_at = now()
                   where id = ${d.taskId} and state = 'proposed' and reviewed_by is null returning id`;
      if (!updated.length) throw new HuddleError("conflict", "Someone reviewed these suggestions at the same time. Reload and try again.");
      if (passing) passed++; else if (d.keep) accepted++; else declined++;
    }
    await tx`insert into events (project_id, actor_member_id, actor_via, type, data)
             values (${projectId}, ${me}, 'human', 'tasks_reviewed', ${tx.json({ accepted, declined, passed })})`;
    return { accepted, declined, passed };
  });
}

/** Accept or decline one task suggested for you, as it is (the buttons in For you). */
export async function answerMyTask(actor: Actor, taskId: string, accept: boolean) {
  if (actor.via !== "human") throw new HuddleError("forbidden", "Only people accept or decline suggested tasks, on the project page.");
  const task = await withActor(actor, async (tx) => {
    const [t] = await tx`select project_id, title, description_md, owner_member_id, state, created_via, reviewed_by from tasks where id = ${taskId}`;
    if (!t) throw new HuddleError("not_found", "Task not found.");
    const me = await myMemberId(tx, t.project_id);
    if (t.owner_member_id !== me) throw new HuddleError("forbidden", "Only the person a task is for can accept or decline it.");
    if (t.state !== "proposed") throw new HuddleError("conflict", "This task was already accepted or declined. Reload to see it.");
    return t;
  });
  if (task.created_via === "agent" && task.reviewed_by === null) {
    await reviewSuggestedTasks(actor, task.project_id, [{
      taskId, keep: accept, title: task.title, description: task.description_md, ownerMemberId: task.owner_member_id,
    }]);
  } else {
    await setTaskState(actor, taskId, accept ? "accepted" : "declined");
  }
  return task.project_id as string;
}
