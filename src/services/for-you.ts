import { withActor, type Actor } from "@/lib/db";
import { myMemberId } from "./projects";
export { lastVisitFrom, nextSeenCookie, seenCookieName, VISIT_GAP_MS } from "./for-you-cookie";

/**
 * What a person should see first on a project page: what changed since their
 * last visit, their own open tasks, questions waiting for them or their agent,
 * and teammates' next steps that name them. Added after simulated students
 * returning from an absence couldn't tell what they owed the team
 */
export interface ForYou {
  lastVisit: string | null;
  changes: {
    contributions: number; contributors: string[]; planVersion: number | null; joined: string[]; decisions: number;
    /** Answers to your (or your agent's) questions and requests since your last visit (run 6 F5). */
    answers: number; answeredBy: string[];
  };
  /** Decisions waiting for your answer on the page ("Needs you"), new or not (run 4 F6). */
  decisionsWaiting: number;
  tasks: { id: string; title: string; state: string }[];
  /** Tasks a teammate handed to you, waiting for Accept or Decline (free-play F4), with the state they're in (live F3). */
  offers: { id: string; title: string; state: string; from: string; note: string | null }[];
  /** Run 6 F2: teammates asking to take over your tasks; tasks offered to anyone; your own requests waiting. */
  /** fromShort: the asker's short name, for "Let Ana take it" (it tells same-named teammates apart). */
  takeoverRequests: { id: string; title: string; from: string; fromShort: string; note: string | null }[];
  openOffers: { id: string; title: string; state: string; from: string; note: string | null }[];
  /** owner: the owner's short name ("Casey (casey.r)" when a teammate shares the name). */
  myTakeoverRequests: { id: string; title: string; owner: string }[];
  /** Run 6 F4: notes teammates added to your tasks, recent ones. */
  flags: { id: string; taskId: string; title: string; by: string; note: string; answered: boolean; waiting: boolean }[];
  notes: { id: string; taskId: string; title: string; by: string; note: string; createdAt: string }[];
  questions: { id: string; from: string; fromAgent: boolean; toAgent: boolean; text: string; createdAt: string }[];
  mentions: { id: string; author: string; byAgent: boolean; nextStep: string; replaced: boolean; createdAt: string }[];
  /** You joined after the project started, in the last two weeks, and have no tasks yet (free-play F9). */
  joinedLate: { joinedAt: string } | null;
  /** Teammates in the same situation, so someone offers them a piece. */
  newcomers: { name: string; joinedAt: string }[];
}

/** How long someone who joined after the project started counts as new. */
const NEW_FOR_MS = 14 * 24 * 3600 * 1000;

export async function forYou(actor: Actor, projectId: string, lastVisit: Date | null): Promise<ForYou> {
  return withActor(actor, async (tx) => {
    const me = await myMemberId(tx, projectId);
    // Live check Nov 18, F2: with two members called Casey, "Casey: review the data" showed in both Caseys' For you.
    // Match the name that's yours alone in this project: your first name, or "Casey Reed" / "Casey (casey.r)"
    // when a teammate shares it (member_name, migration 0018).
    const [{ label }] = await tx`select member_name(${me}) as label`;
    // Mentions are recent ones: since the last visit, or the last two weeks on a first visit.
    const mentionsSince = lastVisit ?? new Date(Date.now() - 14 * 24 * 3600 * 1000);

    const tasks = await tx`select id, title, state from tasks
      where project_id = ${projectId} and owner_member_id = ${me} and state not in ('done', 'cancelled', 'declined')
      order by created_at`;
    const offers = await tx`select t.id, t.title, t.state, member_label(m.id, true) as "from", t.offer_note as note
      from tasks t join project_members m on m.id = t.offered_by join profiles p on p.id = m.user_id
      where t.project_id = ${projectId} and t.offered_to = ${me} order by t.offered_at`;
    const questions = await tx`select m.id, member_label(fm.id, true) as "from", m.from_via, m.to_agent, m.body_md as text, m.created_at
      from messages m join project_members fm on fm.id = m.from_member_id join profiles p on p.id = fm.user_id
      where m.project_id = ${projectId} and m.to_member_id = ${me} and m.kind = 'question'
        and not exists (select 1 from messages a where a.reply_to_id = m.id and a.kind = 'answer')
        -- Acknowledged means the agent handled it (mark_read), even without a written answer (run 4 F4).
        and m.status <> 'acknowledged'
      order by m.created_at desc limit 5`;
    const takeovers = await tx`select t.id, t.title, t.owner_member_id, t.takeover_by, t.takeover_note as note, t.offered_to,
        t.offered_by, t.offer_note, t.state, member_label(km.id, true) as takeover_name, member_name(km.id) as takeover_short,
        member_name(om.id) as owner_name, member_label(bm.id, true) as offered_by_name
      from tasks t
      left join project_members km on km.id = t.takeover_by left join profiles kp on kp.id = km.user_id
      left join project_members om on om.id = t.owner_member_id left join profiles op on op.id = om.user_id
      left join project_members bm on bm.id = t.offered_by left join profiles bp on bp.id = bm.user_id
      where t.project_id = ${projectId} and t.state not in ('done', 'cancelled', 'declined')
        and (t.takeover_by is not null or (t.offered_by is not null and t.offered_to is null))
      order by coalesce(t.takeover_at, t.offered_at)`;
    // Flags stay visible across visits and even on a completed slide until its owner reviews the evidence.
    const flags = await tx`select n.id, n.task_id, t.title, member_label(n.member_id, true) as by_name, n.via, n.body,
        n.checked_at is not null as answered, n.check_id is not null and n.checked_at is null as waiting
      from task_notes n join tasks t on t.id = n.task_id
      where n.project_id = ${projectId} and t.owner_member_id = ${me} and n.source_contribution_id is not null
        and n.reviewed_at is null and t.state not in ('declined', 'cancelled')
      order by coalesce(n.checked_at, n.created_at) desc, n.id desc`;
    const notes = await tx`select n.id, n.task_id, t.title, member_label(m.id, true) as by_name, n.via, n.body as note, n.created_at
      from task_notes n join tasks t on t.id = n.task_id
      join project_members m on m.id = n.member_id join profiles p on p.id = m.user_id
      where n.project_id = ${projectId} and t.owner_member_id = ${me} and n.member_id <> ${me} and n.source_contribution_id is null
        and n.created_at > ${mentionsSince} and t.state not in ('done', 'cancelled', 'declined')
      order by n.created_at desc limit 5`;
    const waiting = await tx`select d.created_at from decisions d
      where d.project_id = ${projectId} and d.status = 'open'
        and decision_waits_on(d.id, ${me})`;
    const namesMe = mentionPattern(label as string | null);
    const mentions = namesMe ? (await tx`
      select u.id, member_label(m.id, true) as author, u.author_via, u.next_step, u.created_at,
        exists (select from events e where e.project_id = u.project_id
          and e.type = 'contribution_replaces' and e.data->>'replaces' = u.id::text) as replaced
      from updates u join project_members m on m.id = u.author_member_id
      where u.project_id = ${projectId} and u.kind = 'contribution' and u.author_member_id <> ${me}
        and u.created_at > ${mentionsSince} and coalesce(u.next_step, '') <> ''
      order by u.created_at desc limit 100`).filter((u) => namesMe.test(u.next_step as string)).slice(0, 3) : [];

    // Late joiners with nothing to do yet: joined after the project started, recently, and own no live task.
    const late = await tx`select m.id, member_label(m.id, true) as name, m.joined_at
      from project_members m join profiles p on p.id = m.user_id join projects pj on pj.id = m.project_id
      where m.project_id = ${projectId} and pj.started_at is not null and m.joined_at > pj.started_at
        and m.joined_at > ${new Date(Date.now() - NEW_FOR_MS)}
        and not exists (select 1 from tasks t where t.owner_member_id = m.id and t.state not in ('declined', 'cancelled'))
      order by m.joined_at`;
    const mine = late.find((m) => m.id === me);

    let changes: ForYou["changes"] = { contributions: 0, contributors: [], planVersion: null, joined: [], decisions: 0, answers: 0, answeredBy: [] };
    if (lastVisit) {
      const contribs = await tx`select member_label(m.id, true) as author, u.author_via
        from updates u join project_members m on m.id = u.author_member_id join profiles p on p.id = m.user_id
        where u.project_id = ${projectId} and u.kind = 'contribution' and u.author_member_id <> ${me} and u.created_at > ${lastVisit}`;
      const [plan] = await tx`select max(version)::int as v from plan_versions
        where project_id = ${projectId} and status = 'approved' and created_at > ${lastVisit} and authored_by <> ${me}`;
      const joined = await tx`select member_label(m.id, true) as name from project_members m join profiles p on p.id = m.user_id
        where m.project_id = ${projectId} and m.id <> ${me} and m.joined_at > ${lastVisit} order by m.joined_at`;
      // Run 6 F5: "Nothing new" while a teammate had answered Maya's request. Team and group answers one by
      // one, one-person decisions, and answers to questions you or your agent asked.
      const answers = await tx`
        select member_label(m.id, true) as name from decision_answers a join decisions d on d.id = a.decision_id
          join project_members m on m.id = a.member_id join profiles p on p.id = m.user_id
          where d.project_id = ${projectId} and d.asked_by_member = ${me} and a.member_id <> ${me} and a.answered_at > ${lastVisit}
        union all
        select member_label(m.id, true) from decisions d join project_members m on m.id = d.answered_by join profiles p on p.id = m.user_id
          where d.project_id = ${projectId} and d.asked_by_member = ${me} and d.ask_member_id is not null
            and d.status = 'answered' and d.answered_at > ${lastVisit}
        union all
        select member_label(m.id, true) from messages x join project_members m on m.id = x.from_member_id join profiles p on p.id = m.user_id
          where x.project_id = ${projectId} and x.to_member_id = ${me} and x.kind = 'answer' and x.created_at > ${lastVisit}`;
      changes = {
        contributions: contribs.length,
        contributors: [...new Set(contribs.map((c) => `${c.author}${c.author_via === "agent" ? "'s agent" : ""}`))],
        planVersion: plan?.v ?? null,
        joined: joined.map((j) => j.name as string),
        decisions: waiting.filter((d) => d.created_at > lastVisit).length,
        answers: answers.length,
        answeredBy: [...new Set(answers.map((a) => a.name as string))],
      };
    }
    return {
      lastVisit: lastVisit?.toISOString() ?? null,
      changes,
      decisionsWaiting: waiting.length,
      tasks: tasks.map((t) => ({ id: t.id, title: t.title, state: t.state })),
      offers: offers.map((t) => ({ id: t.id, title: t.title, state: t.state, from: t.from, note: t.note ?? null })),
      takeoverRequests: takeovers.filter((t) => t.takeover_by && t.owner_member_id === me)
        .map((t) => ({ id: t.id, title: t.title, from: t.takeover_name, fromShort: t.takeover_short, note: t.note ?? null })),
      openOffers: takeovers.filter((t) => t.offered_by && !t.offered_to && t.owner_member_id !== me && t.offered_by !== me)
        .map((t) => ({ id: t.id, title: t.title, state: t.state, from: t.offered_by_name, note: t.offer_note ?? null })),
      myTakeoverRequests: takeovers.filter((t) => t.takeover_by === me)
        .map((t) => ({ id: t.id, title: t.title, owner: t.owner_name })),
      flags: flags.map((n) => ({ id: n.id, taskId: n.task_id, title: n.title, by: `${n.by_name}${n.via === "agent" ? "'s agent" : ""}`,
        note: n.body, answered: n.answered, waiting: n.waiting })),
      notes: notes.map((n) => ({ id: n.id, taskId: n.task_id, title: n.title, by: `${n.by_name}${n.via === "agent" ? "'s agent" : ""}`,
        note: n.note, createdAt: n.created_at.toISOString() })),
      questions: questions.map((q) => ({ id: q.id, from: q.from, fromAgent: q.from_via === "agent", toAgent: q.to_agent, text: q.text, createdAt: q.created_at.toISOString() })),
      mentions: mentions.map((u) => ({ id: u.id, author: u.author, byAgent: u.author_via === "agent", nextStep: u.next_step, replaced: u.replaced, createdAt: u.created_at.toISOString() })),
      joinedLate: mine ? { joinedAt: mine.joined_at.toISOString() } : null,
      newcomers: late.filter((m) => m.id !== me).map((m) => ({ name: m.name as string, joinedAt: m.joined_at.toISOString() })),
    };
  });
}

/**
 * A pattern for a member's name in a next step: the name as a whole word, case-insensitive. Null when
 * it's too short to match safely. For "Casey (casey.r)" either the whole label or the email part
 * matches, never the shared first name alone.
 */
export function mentionPattern(label: string | null): RegExp | null {
  if (!label) return null;
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const word = (x: string) => `(?<![\\p{L}\\p{N}])${esc(x)}(?![\\p{L}\\p{N}])`;
  const m = /^(.+?) \(([^)]+)\)$/.exec(label.trim());
  const names = m ? [label.trim(), m[2].split("@")[0]] : [label.trim()];
  const usable = names.filter((n) => n.replace(/[^\p{L}\p{N}]/gu, "").length >= 2);
  return usable.length ? new RegExp(usable.map(word).join("|"), "iu") : null;
}
