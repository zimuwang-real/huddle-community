import { randomBytes, createHash } from "node:crypto";
import { stripHtmlComments } from "@/lib/markdown";
import { withActor, type Actor, type Tx } from "@/lib/db";
import { HuddleError } from "@/lib/errors";
import { listDecisions } from "./decisions";
import { latestWakeRequest, linkPlanningReply } from "./wakeups";
import { checkWriteLimit } from "./limits";
import { agentModeNote, assertAgentMayWrite } from "./agents";
import { listFiles } from "./files";
import { projectWebUrl } from "./attachments";
import { dueText } from "@/lib/due";
import { taskStateNote } from "@/lib/task-state";
import type { EditTaskInput, UpdatePlanInput } from "./schemas";

export const DEFAULT_PLAN = `## Goal
What the team is making and why.

## Deliverables and deadline
-

## Who does what
-

## Assignment AI rules
Paste the course's AI rules here, word for word.

## Agreed assumptions
-
`;

// A starting document, stored once in the language chosen at project creation.
export const CHINESE_PLAN = `## 项目目标
我们要完成什么？为什么？

## 交付内容和截止时间
-

## 任务分工
-

## 课程对 AI 使用的要求
请在这里粘贴课程关于使用 AI 的原文规定。

## 共同认可的假设
-
`;

/** Throws not_member unless the actor belongs to the project; returns their member id. */
export async function myMemberId(tx: Tx, projectId: string): Promise<string> {
  const [row] = await tx`select my_member_id(${projectId}::uuid) as id`;
  if (!row?.id) {
    // A restricted project is absent from the agent's view. Only members can learn why.
    const [access] = await tx`select effective_agent_mode(${projectId}) as mode, current_via() as via`;
    if (access.via === "agent" && access.mode === "paused") {
      throw new HuddleError("forbidden", "AI access is paused for this project. Tell your person now. Only the project owner can restore project access.");
    }
    throw new HuddleError("not_member", "You are not a member of this project.");
  }
  return row.id as string;
}

export async function currentPlanVersion(tx: Tx, projectId: string): Promise<number> {
  const [row] = await tx`select version from plan_versions where project_id = ${projectId} and status = 'approved'`;
  if (!row) throw new HuddleError("not_found", "This project has no current plan.");
  return row.version as number;
}

export async function ensureProfile(actor: Actor, p: { email: string; name: string; avatarUrl?: string }) {
  return withActor(actor, async (tx) => {
    await tx`insert into profiles (id, display_name, email, avatar_url)
             values (${actor.userId}, ${p.name}, ${p.email}, ${p.avatarUrl ?? null})
             on conflict (id) do update set display_name = excluded.display_name,
               email = excluded.email, avatar_url = excluded.avatar_url`;
  });
}

export async function listProjects(actor: Actor) {
  return withActor(actor, async (tx) => {
    return tx`
      select p.id, p.title, p.created_at,
             (select count(*)::int from project_members m where m.project_id = p.id) as members,
             (select count(*)::int from tasks t
                where t.project_id = p.id and t.owner_member_id = my_member_id(p.id)
                  and t.state not in ('done', 'cancelled', 'declined')) as my_open_tasks,
             (select count(*)::int from decisions d
                where d.project_id = p.id and d.status = 'open'
                  and decision_waits_on(d.id, my_member_id(p.id))) as decisions_for_me
      from projects p order by p.created_at desc`;
  });
}

export async function createProject(actor: Actor, title: string, planMd = DEFAULT_PLAN) {
  const clean = title.trim();
  if (!clean || clean.length > 200) throw new HuddleError("invalid", "Give the project a title (up to 200 characters).");
  const expires = new Date(Date.now() + 180 * 24 * 3600 * 1000); // default; editable in M1
  return withActor(actor, async (tx) => {
    await checkWriteLimit(tx);
    const [row] = await tx`select create_project(${clean}, ${expires}, ${planMd}) as id`;
    return row.id as string;
  });
}

/** The members' sign-in emails, for sharing a file the person puts in Google Drive. Not given to agents. */
export async function memberEmails(actor: Actor, projectId: string) {
  return withActor(actor, async (tx) => {
    const me = await myMemberId(tx, projectId);
    const rows = await tx`
      select pr.email, m.id = ${me} as is_me from project_members m join profiles pr on pr.id = m.user_id
      where m.project_id = ${projectId}`;
    return {
      me: (rows.find((r) => r.is_me)?.email as string | undefined) ?? "",
      teammates: rows.filter((r) => !r.is_me).map((r) => r.email as string).filter(Boolean),
    };
  });
}

export async function getProject(actor: Actor, projectId: string) {
  return withActor(actor, async (tx) => {
    const me = await myMemberId(tx, projectId);
    const [project] = await tx`select id, title, mode, agent_limit, expires_at, created_at, started_at from projects where id = ${projectId}`;
    const members = await tx`
      select m.id, m.user_id, m.role, member_label(m.id, true) as name, member_name(m.id) as short_name, m.id = ${me} as is_me, s.last_seen_at as agent_last_seen,
             ap.name as agent_name, coalesce(ap.mode, 'active') as agent_mode,
             case when 'paused' in (ap.mode, ${project.agent_limit}::text) then 'paused'
                  when 'read_only' in (ap.mode, ${project.agent_limit}::text) then 'read_only'
                  else 'active' end as effective_agent_mode,
             pa.app_name as agent_app, pa.model as agent_model,
             coalesce(mp.more_of, '') as prefers_more_of, coalesce(mp.less_of, '') as prefers_less_of,
             coalesce(mp.notes, '') as preference_notes
      from project_members m
      join profiles pr on pr.id = m.user_id
      left join project_agent_status(${projectId}) s on s.member_id = m.id
      left join agent_profiles ap on ap.user_id = m.user_id
      left join project_agent_apps(${projectId}) pa on pa.member_id = m.id
      left join member_preferences mp on mp.member_id = m.id
      where m.project_id = ${projectId} order by m.joined_at`;
    const [plan] = await tx`
      select version, body_md, change_summary, approved_at from plan_versions
      where project_id = ${projectId} and status = 'approved'`;
    const drafts = await tx`
      select v.version, v.body_md, v.change_summary, v.authored_via, member_label(m.id, true) as author, v.authored_by as author_member_id, v.created_at
      from plan_versions v join project_members m on m.id = v.authored_by join profiles pr on pr.id = m.user_id
      where v.project_id = ${projectId} and v.status = 'draft' order by v.version desc limit 5`;
    const tasks = await tx`
      select t.id, t.title, t.description_md, t.state, t.owner_member_id, member_label(m.id, true) as owner_name,
             t.plan_version, t.updated_at, t.created_via, member_label(cm.id, true) as created_by,
             t.created_by_member, t.due_at, t.offered_to, member_label(om.id, true) as offered_to_name, t.offer_note,
             t.offered_by, member_label(bm.id, true) as offered_by_name,
             -- Run 6 F2: offered to anyone in the team, and a teammate asking to take it over.
             case when t.offered_by is not null and t.offered_to is null then true end as offered_to_anyone,
             t.takeover_by, member_label(km.id, true) as takeover_by_name, t.takeover_note, t.takeover_at,
             (t.created_via = 'agent' and t.state = 'proposed' and t.reviewed_by is null) as suggestion
      from tasks t
      left join project_members m on m.id = t.owner_member_id
      left join profiles pr on pr.id = m.user_id
      join project_members cm on cm.id = t.created_by_member join profiles cp on cp.id = cm.user_id
      left join project_members om on om.id = t.offered_to left join profiles op on op.id = om.user_id
      left join project_members bm on bm.id = t.offered_by left join profiles bp on bp.id = bm.user_id
      left join project_members km on km.id = t.takeover_by left join profiles kp on kp.id = km.user_id
      where t.project_id = ${projectId} order by t.created_at limit 200`;
    // Run 6 F4: notes teammates added to a task (an instructor's correction, say); the newest three each.
    const notes = tasks.length ? await tx`
      select task_id, id, body as note, member_id, by_name, via, created_at, source_contribution_id, reviewed_at from (
        select n.task_id, n.id, n.body, n.member_id, member_label(m.id, true) as by_name, n.via, n.created_at,
               n.source_contribution_id, n.reviewed_at,
               row_number() over (partition by n.task_id order by n.created_at desc) as k
        from task_notes n join project_members m on m.id = n.member_id join profiles pr on pr.id = m.user_id
        where n.project_id = ${projectId}) x
      where k <= 3 or (source_contribution_id is not null and reviewed_at is null) order by created_at` : [];
    const tasksWithNotes = tasks.map((t) => Object.assign(t, {
      notes: notes.filter((n) => n.task_id === t.id)
        .map((n) => ({ id: n.id as string, note: n.note as string, by: `${n.by_name}${n.via === "agent" ? "'s agent" : ""}`,
          by_member_id: n.member_id as string, created_at: n.created_at as Date,
          ...(n.source_contribution_id ? { source_contribution_id: n.source_contribution_id as string, reviewed_at: n.reviewed_at as Date | null } : {}) })),
    }));
    const context = await tx`
      select c.id, c.title, c.source, c.file_name, char_length(c.content) as characters, c.created_at
      from project_context c where c.project_id = ${projectId} and c.removed_at is null
      order by c.created_at limit 50`;
    const contributions = await tx`
      select u.id, u.summary, u.author_via, member_label(m.id, true) as author, u.author_member_id, u.plan_version, u.created_at, u.task_id
      from updates u join project_members m on m.id = u.author_member_id join profiles pr on pr.id = m.user_id
      where u.project_id = ${projectId} and u.kind = 'contribution'
      order by u.created_at desc limit 20`;
    // Run 6 F9: a contribution its author replaced with a corrected one (handoff.ts REPLACES_EVENT).
    const replaced = contributions.length ? await tx`select data->>'replaces' as id, subject_id as by from events
      where project_id = ${projectId} and type = 'contribution_replaces'
        and data->>'replaces' = any(${contributions.map((c) => c.id as string)}::text[]) order by id` : [];
    for (const c of contributions) {
      const by = replaced.filter((r) => r.id === c.id).at(-1)?.by;
      if (by) Object.assign(c, { replaced_by: by as string });
    }
    const decisions = await listDecisions(tx, projectId);
    const wakeRequest = await latestWakeRequest(tx, projectId, me);
    const [{ wakes }] = await tx`select exists (select 1 from run_triggers where user_id = ${actor.userId} and enabled) as wakes`;
    return {
      project, my_member_id: me, members, plan, plan_drafts: drafts, tasks: tasksWithNotes, context,
      setting_up: project.started_at === null, recent_contributions: contributions,
      decisions, wake_request: wakeRequest, my_wakeup_set: wakes as boolean,
    };
  });
}

const FINISHED = new Set(["done", "cancelled", "declined"]);
// Fields most tasks and decisions leave empty: left out of the agent's view when they are.
const TASK_OPTIONAL = ["due_at", "offered_to", "offered_to_name", "offer_note", "offered_by", "offered_by_name", "offered_to_anyone",
  "takeover_by", "takeover_by_name", "takeover_note", "takeover_at", "notes"];
const DECISION_OPTIONAL = ["answers", "waiting_for", "answer", "answered_by", "answered_at", "task_id", "task_title",
  "contribution_id", "for_member_id", "for_member_ids", "close_reason", "context", "answered_by_member_id"];
function dropEmpty<T extends object>(row: T, keys: string[]): T {
  const out = { ...row } as Record<string, unknown>;
  for (const k of keys) {
    const v = out[k];
    if (v === null || v === undefined || (Array.isArray(v) && v.length === 0)) delete out[k];
  }
  return out as T;
}
const clip = (text: string | null | undefined, max: number) =>
  text && text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text ?? "";

/**
 * get_project for agents: the same fields as the page's view, lighter. Agents re-read
 * the project often: in the Nov 15 free-play test one 7-minute turn read 118 KB of it
 * (F10), and in run 5 reads reached 85-111K characters (F7). By default teammates' task
 * descriptions, contribution summaries and open decisions' context and answers are
 * shortened (get_contribution has the full text; your own tasks and open suggestions stay
 * whole), decided questions keep only the question and the outcome, and only the newest
 * plan draft keeps its text. `full` returns all of that in full. Either way, with
 * `planVersionSeen` equal to the current version the plan's text is left out (run 5 F7:
 * `full` used to bring it back).
 */
export async function getProjectForAgent(actor: Actor, projectId: string,
                                         opts: { planVersionSeen?: number; full?: boolean } = {}) {
  const [view, modeNote, files] = await Promise.all([
    getProject(actor, projectId),
    withActor(actor, (tx) => agentModeNote(tx, actor, projectId)),
    listFiles(actor, projectId, { limit: 11 }),
  ]);
  // Shared files, newest first: enough to find one; list_files has them all.
  const sharedFiles = files.slice(0, 10).map((f) => dropEmpty({
    file_id: f.file_id, name: f.name, size: f.size_text, added_by: f.added_by, added_by_member_id: f.added_by_member_id,
    note: f.note ? clip(f.note, 120) : null, task_id: f.task_id, link: f.link, open_url: f.open_url, added_at: f.added_at,
    in_google_drive: f.in_google_drive || null,
  }, ["note", "task_id", "in_google_drive"]));
  // The page's full address, for agents to give their person (live check, Nov 19).
  const pagePart = { page_url: projectWebUrl(projectId) };
  const filesPart = { files: sharedFiles, ...(files.length > 10 ? { more_files: "list_files has the rest" } : {}) };
  const unchanged = opts.planVersionSeen !== undefined && opts.planVersionSeen === view.plan?.version;
  const plan = unchanged
    ? { ...view.plan, body_md: undefined, unchanged: true,
        note: `The plan is still v${view.plan.version}, as you read it. Call get_project without plan_version_seen to read it again.` }
    : view.plan;
  if (opts.full) return { ...(modeNote ? { your_mode: modeNote } : {}), ...pagePart, ...view, plan, ...filesPart };
  const me = view.my_member_id;
  return {
    ...(modeNote ? { your_mode: modeNote } : {}),
    ...pagePart,
    ...view,
    plan,
    plan_drafts: view.plan_drafts.map((d, i) => (i === 0 ? d : { ...d, body_md: undefined })),
    tasks: view.tasks.map((t) => dropEmpty(t.owner_member_id === me || t.suggestion ? t
      : { ...t, description_md: FINISHED.has(t.state) ? "" : clip(t.description_md, 120) }, TASK_OPTIONAL)),
    recent_contributions: view.recent_contributions.map((c) => ({ ...c, summary: clip(c.summary, 160) })),
    ...filesPart,
    decisions: view.decisions.map((d) => dropEmpty(d.status === "open"
      ? { ...d, context: clip(d.context, 200), answers: d.answers.map((a) => ({ ...a, answer: clip(a.answer, 200) })) }
      // Decided: what was asked and what came of it, so agents don't ask again (run 5: 23K characters of decisions).
      : { id: d.id, question: d.question, status: d.status, for_name: d.for_name, for_member_id: d.for_member_id,
          for_member_ids: d.for_member_ids, asked_by: d.asked_by, asked_by_member_id: d.asked_by_member_id,
          answer: clip(d.answer, 300), team_reply_note: d.team_reply_note, answered_by: d.answered_by, answered_by_member_id: d.answered_by_member_id,
          task_id: d.task_id, close_reason: d.close_reason },
    DECISION_OPTIONAL)),
    shortened: "Teammates' task descriptions, contribution summaries and open decisions' context and answers are shortened, and closed " +
      "questions show a summary. Use get_contribution for the full post or full: true for all project details except a plan you've already read.",
  };
}

/**
 * A marker that changes when the project page would show something new: any
 * event (contribution, question, plan, task, join) or a member's agent
 * checking in for the first time. Routine check-ins don't change it.
 */
export async function projectActivity(actor: Actor, projectId: string): Promise<string> {
  return withActor(actor, async (tx) => {
    await myMemberId(tx, projectId);
    const [row] = await tx`
      select (select coalesce(max(id), 0) from events where project_id = ${projectId}) as event,
             (select count(last_seen_at)::int from project_agent_status(${projectId})) as agents`;
    return `${row.event}.${row.agents}`;
  });
}

/**
 * A person saves the plan on the page. `basedOn` is the version the page showed when they
 * started editing: if someone changed the plan since, the save is refused instead of
 * overwriting their change (live test 2), the same guard agents get. Without it (restoring
 * a version), it's based on the current plan.
 */
export async function savePlan(actor: Actor, projectId: string, body: string, summary: string, basedOn?: number) {
  if (actor.via !== "human") throw new HuddleError("forbidden", "Only a person saves the plan on the page; agents use update_plan.");
  body = stripHtmlComments(body);
  summary = stripHtmlComments(summary);
  if (!body.trim()) throw new HuddleError("invalid", "The plan can't be empty.");
  if (body.length > 50000) throw new HuddleError("invalid", "The plan is too long (50,000 characters max).");
  return withActor(actor, async (tx) => {
    await checkWriteLimit(tx);
    const [current] = basedOn === undefined
      ? await tx`select version from plan_versions where project_id = ${projectId} and status = 'approved'` : [];
    const base = basedOn ?? (current?.version as number | undefined) ?? null;
    try {
      const [row] = await tx`select update_plan(${projectId}, ${body}, ${summary}, ${base}) as version`;
      return row.version as number;
    } catch (e) {
      const err = e as { code?: string };
      if (err?.code === "HU409" && actor.via === "human") {
        throw new HuddleError("conflict", "Someone saved a new version of the plan while you were editing. " +
          "Copy your changes, reload the page, and add them to the new version.");
      }
      throw e;
    }
  });
}

// ---------- plan history: every saved version is kept, like commits ----------

/** Every version of the plan, newest first: the current one, earlier ones, and agents' drafts. */
export async function planHistory(actor: Actor, projectId: string) {
  return withActor(actor, async (tx) => {
    await myMemberId(tx, projectId);
    return tx`
      select v.version, v.status, v.change_summary, v.authored_via, member_label(m.id, true) as author, v.created_at,
             char_length(v.body_md) as characters
      from plan_versions v join project_members m on m.id = v.authored_by join profiles pr on pr.id = m.user_id
      where v.project_id = ${projectId} order by v.version desc limit 500`;
  });
}

/**
 * One version of the plan and the text it changed: the version it was based
 * on, or else the nearest earlier version that was the plan at some point.
 */
export async function planVersion(actor: Actor, projectId: string, version: number) {
  return withActor(actor, async (tx) => {
    await myMemberId(tx, projectId);
    const [v] = await tx`
      select v.version, v.status, v.body_md, v.change_summary, v.based_on, v.authored_via, member_label(m.id, true) as author, v.created_at
      from plan_versions v join project_members m on m.id = v.authored_by join profiles pr on pr.id = m.user_id
      where v.project_id = ${projectId} and v.version = ${version}`;
    if (!v) throw new HuddleError("not_found", "That plan version doesn't exist.");
    const [previous] = await tx`
      select version, body_md from plan_versions
      where project_id = ${projectId} and version < ${version}
        and (version = ${v.based_on ?? -1} or status in ('approved', 'superseded'))
      order by (version = ${v.based_on ?? -1}) desc, version desc limit 1`;
    return {
      version: v.version as number, status: v.status as string, body_md: v.body_md as string,
      change_summary: v.change_summary as string | null, authored_via: v.authored_via as "human" | "agent",
      author: v.author as string, created_at: v.created_at as Date,
      previous: previous ? { version: previous.version as number, body_md: previous.body_md as string } : null,
    };
  });
}

/** Makes an earlier version the plan again, as a new version, so nothing in the history is lost (like `git revert`). */
export async function restorePlanVersion(actor: Actor, projectId: string, version: number) {
  const v = await planVersion(actor, projectId, version);
  if (v.status === "approved") throw new HuddleError("invalid", "That version is already the current plan.");
  return savePlan(actor, projectId, v.body_md, `Restored v${version}`);
}

const LONG_PLAN = 20000;

/**
 * A new current plan, by a person or an active agent, as long as nobody changed the plan since they read it.
 * An agent's change that reads like a progress update isn't saved unless it confirms (run 5 F6: a warning
 * after the save didn't stop the plan growing into a 45,000-character status log).
 */
export async function updatePlan(actor: Actor, input: UpdatePlanInput) {
  if (!input.body_md.trim()) throw new HuddleError("invalid", "The plan can't be empty.");
  if (input.body_md.length > 50000) throw new HuddleError("invalid", "The plan is too long (50,000 characters max).");
  const summary = cutAtWord(input.change_summary.trim(), 300);
  return withActor(actor, async (tx) => {
    await myMemberId(tx, input.project_id);
    await checkWriteLimit(tx);
    await assertAgentMayWrite(tx, actor, input.project_id);
    await linkPlanningReply(tx, input.planning_ref);
    const [before] = await tx`select body_md from plan_versions
      where project_id = ${input.project_id} and version = ${input.based_on_version} and status = 'approved'`;
    const flagged = before ? statusLines(before.body_md as string, input.body_md, input.change_summary) : [];
    if (flagged.length && actor.via === "agent" && !input.confirm_status_in_plan) {
      throw new HuddleError("invalid",
        `Not saved: this change reads like a progress update (for example: "${clip(flagged[0], 140)}"). The plan holds the agreed ` +
        "approach, deliverables, deadlines and who does what. Post progress, answers and confirmations with post_contribution, and " +
        "move task states with set_task_state; leave the plan as it is. If the change really alters the approach, deadlines or who " +
        "does what, send it again with confirm_status_in_plan: true.");
    }
    const [row] = await tx`select update_plan(${input.project_id}, ${input.body_md}, ${summary}, ${input.based_on_version}) as version`;
    return {
      version: row.version as number,
      next: "The plan changed right away. Tell your human what you changed; teammates see it on the project page and can undo it from the plan's History.",
      ...(summary !== input.change_summary.trim() ? { change_summary_note: "change_summary was cut to 300 characters; keep it to one line." } : {}),
      ...(input.body_md.length > LONG_PLAN ? {
        plan_length_note: `The plan is now ${input.body_md.length.toLocaleString("en-US")} characters, and everyone rereads it. ` +
          "Keep it to the current agreement; history and progress belong in contributions.",
      } : {}),
    };
  });
}

/** `text` cut to `max` characters at a word, with an ellipsis. */
export function cutAtWord(text: string, max: number) {
  if (text.length <= max) return text;
  const head = text.slice(0, max - 1);
  const space = head.lastIndexOf(" ");
  return `${(space > max * 0.6 ? head.slice(0, space) : head).trimEnd()}…`;
}

// Run 5 added "newly read", "answered", "replied", "responded": its status versions mostly recorded who
// had answered what. On run 5's 19 agent plan changes this flags 8 of the tester's 10 status-only versions
// and 1 of 9 others.
const STATUS_LINE = /\b(status|progress|done|complete[ds]?|delivered|finished|submitted|posted|uploaded|in review|as of|so far|now ready|is ready|newly read|answered|replied|responded)\b|✅|☑|✔/i;
const STATUS_SUMMARY = /\b(status|progress|done|complete[ds]?|delivered|finished|posted|marked|uploaded|newly read)\b/i;

const lines = (text: string) => text.split("\n").map((l) => l.trim()).filter((l) => l && !/^#+\s/.test(l));

/**
 * The added lines that record progress, when a plan change reads like a progress update (run 2,
 * run 4 and run 5: the plan became a status ledger of 30,000 to 45,000 characters). A change reads
 * so when most added lines are status lines, or the summary says it's a status update and the
 * change adds status lines. Empty otherwise.
 */
export function statusLines(before: string, after: string, summary: string) {
  const old = new Set(lines(before));
  const added = lines(after).filter((l) => !old.has(l));
  const status = added.filter((l) => STATUS_LINE.test(l));
  return added.length && (status.length / added.length >= 0.5 || (status.length > 0 && STATUS_SUMMARY.test(summary))) ? status : [];
}

export function looksLikeStatus(before: string, after: string, summary: string) {
  return statusLines(before, after, summary).length > 0;
}

// Compare the agreement in reading order. A heading can carry the whole scope,
// and moving the same task under another person's name changes its owner.
// Keep this separate from statusLines, which detects agents posting progress.
function comparisonLines(text: string) {
  return text.split("\n").map(l => l.trim().replace(/^#{1,6}\s+/, "## ")).filter(Boolean);
}

function agreementLines(all: string[]) {
  return all.filter((line, i) => {
    if (!line.startsWith("## ")) return !STATUS_LINE.test(line);
    // Ignore a generic title for progress notes, but keep headings like "Status of route A".
    return !(/^## (updates?|status|progress)( notes?| updates?)?$/i.test(line) && STATUS_LINE.test(all[i + 1] ?? ""));
  });
}

/** The lines a plan change added and removed, apart from progress notes (run 6 F9). */
export function planChangedLines(before: string, after: string, max = 6) {
  const a = agreementLines(comparisonLines(before));
  const b = agreementLines(comparisonLines(after));
  const old = new Set(a);
  const current = new Set(b);
  const added = b.filter(l => !old.has(l));
  const removed = a.filter(l => !current.has(l));
  const excerpt = (rows: string[]) => rows.slice(0, max).map(l => l.length > 200 ? `${l.slice(0, 199)}…` : l);
  if (added.length || removed.length) return { added: excerpt(added), removed: excerpt(removed) };

  // A reorder or repeated line has no new words. Show the changed span in
  // each version, including an immediately preceding heading for context.
  let start = 0;
  while (start < a.length && a[start] === b[start]) start++;
  if (start === a.length && start === b.length) return { added: [], removed: [] };
  let end = 0;
  while (end < Math.min(a.length, b.length) - start && a.at(-1 - end) === b.at(-1 - end)) end++;
  if (a[start - 1]?.startsWith("## ")) start--;
  return { added: excerpt(b.slice(start, b.length - end)), removed: excerpt(a.slice(start, a.length - end)) };
}

export function planChange(before: string, after: string): "same" | "progress" | "changed" {
  const a = comparisonLines(before);
  const b = comparisonLines(after);
  if (a.join("\n") === b.join("\n")) return "same";
  return agreementLines(a).join("\n") === agreementLines(b).join("\n") ? "progress" : "changed";
}

/** An active agent moves a task its own person owns: accepting or declining a suggestion, starting, finishing. */
export async function setOwnTaskState(actor: Actor, taskId: string, state: string) {
  if (actor.via !== "agent") throw new HuddleError("forbidden", "People change tasks on the project page.");
  return withActor(actor, async (tx) => {
    await checkWriteLimit(tx);
    const [row] = await tx`select set_own_task_state(${taskId}, ${state}::task_state) as was`;
    return { task_id: taskId, from: row.was as string, to: state };
  });
}

/** Returns the raw invite token. Only its hash is stored. */
export async function createInvite(actor: Actor, projectId: string) {
  const token = randomBytes(32).toString("base64url");
  const hash = createHash("sha256").update(token, "utf8").digest("hex");
  await withActor(actor, async (tx) => {
    const me = await myMemberId(tx, projectId);
    await checkWriteLimit(tx);
    await tx`insert into invites (project_id, token_hash, created_by, expires_at, max_uses)
             values (${projectId}, ${hash}, ${me}, ${new Date(Date.now() + 14 * 24 * 3600 * 1000)}, 10)`;
  });
  return token;
}

export async function acceptInvite(actor: Actor, token: string) {
  return withActor(actor, async (tx) => {
    await checkWriteLimit(tx);
    const [row] = await tx`select accept_invite(${token}) as project_id`;
    return row.project_id as string;
  });
}

export async function createTask(actor: Actor, projectId: string, t: { title: string; description?: string; ownerMemberId?: string }) {
  const title = stripHtmlComments(t.title).trim();
  if (!title || title.length > 200) throw new HuddleError("invalid", "Give the task a title (up to 200 characters).");
  const description = stripHtmlComments(t.description ?? "");
  return withActor(actor, async (tx) => {
    const me = await myMemberId(tx, projectId);
    await checkWriteLimit(tx);
    const version = await currentPlanVersion(tx, projectId);
    const [row] = await tx`
      insert into tasks (project_id, title, description_md, owner_member_id, state, plan_version,
                         created_by_member, created_via)
      values (${projectId}, ${title}, ${description}, ${t.ownerMemberId || null},
              ${t.ownerMemberId === me ? "accepted" : "proposed"}, ${version}, ${me}, 'human')
      returning id`;
    await tx`insert into events (project_id, actor_member_id, actor_via, type, subject_id, data)
             values (${projectId}, ${me}, 'human', 'task_created', ${row.id}, ${tx.json({ title })})`;
    return row.id as string;
  });
}

/**
 * A person moves a task on the page: their own, or an unowned one. The database refuses
 * anyone else's (migration 0015; free-play F1).
 */
export async function setTaskState(actor: Actor, taskId: string, state: string) {
  return withActor(actor, async (tx) => {
    const [task] = await tx`select project_id, state from tasks where id = ${taskId}`;
    if (!task) throw new HuddleError("not_found", "Task not found.");
    const me = await myMemberId(tx, task.project_id);
    await checkWriteLimit(tx);
    const updated = await tx`update tasks set state = ${state}::task_state, updated_at = now()
                             where id = ${taskId} and state = ${task.state}::task_state returning id`;
    if (!updated.length) throw new HuddleError("conflict", "Someone changed this task at the same time. Reload and try again.");
    await tx`insert into events (project_id, actor_member_id, actor_via, type, subject_id, data)
             values (${task.project_id}, ${me}, 'human', 'task_state', ${taskId}, ${tx.json({ from: task.state, to: state })})`;
  });
}

// ---------- due dates, hand-offs, withdrawn suggestions (free-play F4) ----------

/**
 * The owner (person or agent), or anyone for an unowned task, sets or clears its due date. `zone` is
 * the time zone it was given in, for the readable echo (run 6 F3).
 */
export async function setTaskDue(actor: Actor, taskId: string, due: Date | null, zone?: string) {
  if (due && Number.isNaN(due.getTime())) throw new HuddleError("invalid", "That isn't a date.");
  return withActor(actor, async (tx) => {
    await checkWriteLimit(tx);
    await tx`select set_task_due(${taskId}, ${due})`;
    const [t] = await tx`select project_id, due_at, title from tasks where id = ${taskId}`;
    const at = (t.due_at as Date | null) ?? null;
    return {
      task_id: taskId, title: t.title as string, due_at: at, project_id: t.project_id as string,
      ...(at && zone ? { due: dueText(at, zone, { withZone: true }) } : {}),
    };
  });
}

/**
 * The owner hands a task to another member, who accepts or declines; `to` null takes the offer back.
 * `anyone` offers it to the whole team instead, and the first to accept takes it (run 6 F2).
 */
export async function offerTask(actor: Actor, taskId: string, to: string | null, note?: string, anyone = false) {
  return withActor(actor, async (tx) => {
    await checkWriteLimit(tx);
    await tx`select offer_task(${taskId}, ${to}, ${note ? stripHtmlComments(note) : null}, ${anyone})`;
    const t = await taskSummary(tx, taskId);
    return { ...t, ...(anyone ? { offered_to_anyone: true } : {}) };
  });
}

/**
 * A task's owner, state and pending hand-over, with member ids and names that tell same-named members
 * apart, for agents' replies after a hand-over or take-over (live two-person check, Nov 18, F1 and F3).
 */
export async function taskSummary(tx: Tx, taskId: string) {
  const [t] = await tx`select t.project_id, t.title, t.state, t.owner_member_id, member_name(t.owner_member_id) as owner,
      t.offered_to, member_name(t.offered_to) as offered_to_name, t.takeover_by, member_name(t.takeover_by) as takeover_by_name
    from tasks t where t.id = ${taskId}`;
  if (!t) throw new HuddleError("not_found", "Task not found.");
  return {
    task_id: taskId, project_id: t.project_id as string, title: t.title as string,
    state: t.state as string, state_note: taskStateNote(t.state as string),
    owner_member_id: (t.owner_member_id as string | null) ?? null, owner: (t.owner as string | null) ?? null,
    offered_to: (t.offered_to as string | null) ?? null,
    ...(t.offered_to ? { offered_to_name: t.offered_to_name as string } : {}),
    ...(t.takeover_by ? { takeover_by: t.takeover_by as string, takeover_by_name: t.takeover_by_name as string } : {}),
  };
}

/**
 * A teammate asks to take over a task someone else owns (run 6 F2: Leo was sick, Maya did his part,
 * and the task stayed his). The owner says yes or no. If nobody's yes is needed (the task has no
 * owner, or it was already offered to anyone or to the caller), it's theirs at once.
 */
export async function requestTakeover(actor: Actor, taskId: string, note?: string, cancel = false) {
  return withActor(actor, async (tx) => {
    await checkWriteLimit(tx);
    const [r] = await tx`select request_task_takeover(${taskId}, ${note ? stripHtmlComments(note).trim() : null}, ${cancel}) as outcome`;
    const t = await taskSummary(tx, taskId);
    const owner = t.owner ?? "its owner";
    const outcome = r.outcome as "requested" | "taken" | "withdrawn";
    return {
      ...t, outcome,
      next: outcome === "requested"
        ? `It stays ${owner}'s until ${owner} (or their agent) says yes; it shows in their For you with Let them take it and Keep it. ` +
          "Tell your human it's waiting for that."
        : outcome === "taken"
          ? `It's your person's task now, as it was: ${t.state_note} Tell them, and keep it current with set_task_state. ` +
            "The task list shows the new owner; change the plan's Who does what only if your human asks."
          : "Your request is taken back.",
    };
  });
}

/** The owner (person or agent) lets the teammate who asked take the task over, or keeps it. */
export async function answerTakeover(actor: Actor, taskId: string, accept: boolean) {
  return withActor(actor, async (tx) => {
    await checkWriteLimit(tx);
    await tx`select answer_task_takeover(${taskId}, ${accept})`;
    const t = await taskSummary(tx, taskId);
    return {
      ...t, accepted: accept,
      next: accept
        ? `It's ${t.owner}'s now, in the state it was (${t.state_note}) The task list shows the new owner, so there's no need ` +
          "to change the plan for this; change its Who does what only if your human asks. Tell your human."
        : "It stays your person's. Tell your human, and let the teammate know why if it helps.",
    };
  });
}

/**
 * Anyone in the project (person or agent) adds a short note to any task, such as an instructor's
 * correction (run 6 F4: "draft the cleaning log" stayed on Dev's task after the course dropped it).
 * It shows on the task and reaches its owner; only the owner changes the task itself.
 */
export async function addTaskNote(actor: Actor, taskId: string, note: string, sourceContributionId?: string, expectedProjectId?: string) {
  const text = stripHtmlComments(note).trim();
  return withActor(actor, async (tx) => {
    await checkWriteLimit(tx);
    const t = await taskSummary(tx, taskId);
    if (expectedProjectId && t.project_id !== expectedProjectId) throw new HuddleError("not_found", "Task not found in this project.");
    const [r] = sourceContributionId
      ? await tx`select link_task_evidence(${taskId}, ${text}, ${sourceContributionId}) as id`
      : await tx`select add_task_note(${taskId}, ${text}) as id`;
    const owner = t.owner;
    return {
      note_id: r.id as string, task_id: taskId, project_id: t.project_id, title: t.title,
      owner_member_id: t.owner_member_id, owner,
      ...(sourceContributionId ? { source_contribution_id: sourceContributionId } : {}),
      next: sourceContributionId
        ? `The source is flagged for ${owner} to review. This did not request an agent check or change the task.`
        : owner
        ? `The note shows on the task and in ${owner}'s For you and their agent's whats_new. Only ${owner} (or their agent) changes the task itself.`
        : "The note shows on the task.",
    };
  });
}

/** The member a task was handed to accepts it (it becomes theirs) or declines it (it stays with the owner). */
export async function answerTaskOffer(actor: Actor, taskId: string, accept: boolean) {
  return withActor(actor, async (tx) => {
    await checkWriteLimit(tx);
    await tx`select answer_task_offer(${taskId}, ${accept})`;
    const [t] = await tx`select project_id from tasks where id = ${taskId}`;
    return t.project_id as string;
  });
}

/** Whoever suggested a task (or their agent) takes it back while nobody has decided it. */
export async function withdrawSuggestion(actor: Actor, taskId: string) {
  return withActor(actor, async (tx) => {
    await checkWriteLimit(tx);
    await tx`select withdraw_suggestion(${taskId})`;
    const [t] = await tx`select project_id from tasks where id = ${taskId}`;
    return { task_id: taskId, project_id: t.project_id as string, state: "cancelled" };
  });
}

/**
 * Edits a task's title and description (run 5 F5: accepted tasks kept "Proposed" titles, old deadlines
 * and a removed deliverable). The owner (person or agent), anyone for an unowned task, or whoever
 * suggested it while nobody has decided it. The old text stays in the task_edited event.
 */
export async function editTask(actor: Actor, input: EditTaskInput) {
  if (input.title === undefined && input.description === undefined) {
    throw new HuddleError("invalid", "Pass a new title, a new description, or both.");
  }
  return withActor(actor, async (tx) => {
    await checkWriteLimit(tx);
    await tx`select edit_task(${input.task_id}, ${input.title ?? null}::text, ${input.description ?? null}::text)`;
    const [t] = await tx`select project_id, title, description_md, state, owner_member_id from tasks where id = ${input.task_id}`;
    return {
      task_id: input.task_id, project_id: t.project_id as string, title: t.title as string,
      description_md: t.description_md as string, state: t.state as string,
    };
  });
}
