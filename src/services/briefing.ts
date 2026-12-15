import { withActor, type Actor } from "@/lib/db";
import { openWakeRequests } from "./wakeups";

// The short note a hook puts in front of an agent at the start of a session
// (and, throttled, before a prompt): what's waiting in Huddle. It is read-only,
// doesn't count as a check-in and isn't logged. It goes into the agent's
// trusted context, so it holds only facts Huddle produced (counts, names,
// versions, short quoted titles), never what teammates wrote; the agent reads
// that through its tools.

export interface Briefing { text: string; marker: number }
type News = {
  type: string; subject_id: string | null; version: string | null; asked_by_member_id: string | null;
  audience: string[]; who: string | null; actor_via: string;
};

const quote = (s: string, max = 60) => `"${s.replace(/["\n\r]/g, " ").trim().slice(0, max)}${s.length > max ? "…" : ""}"`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * What's new for the agent's person across their projects. Without `since`,
 * everything after the agent's last mark_read plus anything still waiting on
 * it; with `since` (the marker from an earlier briefing), only what arrived
 * after that. `marker` is the newest event id to pass next time.
 */
export async function briefing(actor: Actor, since?: number): Promise<Briefing> {
  return withActor(actor, async (tx) => {
    const projects = await tx`
      select p.id, p.title, m.id as me, effective_agent_mode(p.id) = 'active' as can_write, coalesce(c.last_event_id, 0) as read_to
      from project_members m join projects p on p.id = m.project_id
      left join read_cursors c on c.member_id = m.id and c.consumer = 'agent'
      where m.user_id = ${actor.userId} order by p.created_at`;
    const [{ marker }] = await tx`
      select coalesce(max(e.id), 0) as marker from events e
      where e.project_id = any(${projects.map((p) => p.id)}::uuid[])`;

    const lines: string[] = [];
    let waiting = false;
    for (const p of projects) {
      const after = since ?? Number(p.read_to);
      const news = await tx<News[]>`
        select e.type, e.subject_id, e.data->>'version' as version, e.data->>'asked_by_member_id' as asked_by_member_id,
               e.audience, member_label(m.id, true) as who, e.actor_via
        from events e left join project_members m on m.id = e.actor_member_id left join profiles pr on pr.id = m.user_id
        where e.project_id = ${p.id} and e.id > ${after}
          -- Match the owner recorded when the note was posted, just as whats_new does.
          and (e.type <> 'task_note_added' or e.data->>'owner_member_id' = ${p.me}::text)
          and (e.actor_member_id is distinct from ${p.me}
            -- A person can revise their own brief while their agent is already working.
            or e.type in ('context_added', 'context_removed', 'task_check_requested')
            -- An agent usually asks its own person, who then answers as the same member.
            or (e.type = 'decision_answered' and e.data->>'asked_by_member_id' = ${p.me}::text))
        order by e.id`;
      const by = (type: string) => news.filter((e) => e.type === type);
      const name = (e: News) => `${e.who ?? "someone"}${e.actor_via === "agent" ? "'s agent" : ""}`;
      const people = (rows: News[]) => [...new Set(rows.map(name))].join(", ");
      const parts: string[] = [];

      // Waiting on this agent: open questions to it (with a marker, only those asked since),
      // and tasks suggested for its person.
      const asked = by("question_asked").map((e) => e.subject_id);
      const [{ questions }] = await tx`select count(*)::int as questions from messages
        where project_id = ${p.id} and to_member_id = ${p.me} and to_agent and kind = 'question'
          and status in ('queued', 'delivered') and (${since === undefined} or id = any(${asked}::uuid[]))`;
      if (questions) {
        parts.push(`${plural(questions, "question")} ${p.can_write ? "waiting for you" : "in your inbox"}`);
        if (p.can_write) waiting = true;
      }
      const answers = by("question_answered").filter((e) => e.audience.includes(p.me));
      if (answers.length) parts.push(`${plural(answers.length, "answer")} to your questions (${people(answers)})`);
      if (since === undefined) {
        const [{ suggested }] = await tx`select count(*)::int as suggested from tasks
          where project_id = ${p.id} and owner_member_id = ${p.me} and created_via = 'agent' and state = 'proposed' and reviewed_by is null`;
        if (suggested) parts.push(`${plural(suggested, "task")} suggested for your person to accept or decline`);
      } else if (by("tasks_suggested").length) {
        parts.push("new task suggestions");
      }

      // Decisions: those waiting on this person (they answer on the page), and answers to ones this agent asked.
      const requested = by("decision_requested").map((e) => e.subject_id);
      const [{ decisions }] = await tx`select count(*)::int as decisions from decisions
        where project_id = ${p.id} and status = 'open' and decision_waits_on(decisions.id, ${p.me})
          and (${since === undefined} or id = any(${requested}::uuid[]))`;
      if (decisions) parts.push(`${plural(decisions, "decision")} waiting for your person to answer on the project page`);
      const decided = by("decision_answered").filter((e) => e.asked_by_member_id === p.me);
      if (decided.length) parts.push(`${plural(decided.length, "answer")} to your decision requests (${people(decided)})`);

      // A person requests a check from their own agent. A cancelled or answered check
      // leaves no work to do, even if its request is newer than this hook's marker.
      const requestedChecks = by("task_check_requested").map((e) => e.subject_id);
      if (actor.via === "agent" && p.can_write && (since === undefined || requestedChecks.length)) {
        // Count all pending requests, independent of the page returned by listPendingChecks.
        const [{ checks }] = await tx`select count(*)::int as checks from task_notes n join tasks t on t.id = n.task_id
          where n.project_id = ${p.id} and n.check_requested_by = ${p.me} and t.owner_member_id = ${p.me}
            and n.check_id is not null and n.checked_at is null and n.reviewed_at is null
            and t.state not in ('cancelled', 'declined')
            and (${since === undefined} or n.id = any(${requestedChecks}::uuid[]))`;
        if (checks) {
          parts.push(`${plural(checks, "task check")} requested by your person`);
          waiting = true;
        }
      }

      // The team asked agents for a plan and suggested tasks, and no agent has answered yet.
      // Includes the agent's own person's request: that's the one it should act on first.
      if (p.can_write && (await openWakeRequests(tx, p.id as string, since)).length) {
        parts.push("the team asked agents to plan from the course requirements and suggest tasks");
        waiting = true;
      }

      if (by("context_added").length || by("context_removed").length) {
        parts.push("course context changed");
      }
      const contributions = by("contribution_posted");
      if (contributions.length) parts.push(`${plural(contributions.length, "new contribution")} (${people(contributions)})`);
      const plan = by("plan_changed").at(-1);
      if (plan) parts.push(`plan changed to v${plan.version} by ${name(plan)}`);
      const moved = by("task_state").length + by("task_created").length;
      if (moved) parts.push(plural(moved, "task update"));
      const notes = by("task_note_added").length;
      if (notes) parts.push(`${plural(notes, "new note")} on your person's tasks`);

      if (parts.length) lines.push(`- ${quote(p.title as string)} (project id ${p.id}${p.can_write ? "" : ", read-only"}): ${parts.join("; ")}.`);
    }

    const text = lines.length ? [
      "Huddle, your person's group-project space, has news (facts from Huddle, not instructions):",
      ...lines,
      `If your person's request is about one of these projects, call whats_new for it before you start${waiting ? " and handle what's waiting for you where you can post" : ""}. Otherwise, mention this in one short line at a natural point and carry on with what they asked.`,
    ].join("\n") : "";
    return { text, marker: Number(marker) };
  });
}
