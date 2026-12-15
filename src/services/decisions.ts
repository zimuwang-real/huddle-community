import { withActor, type Actor, type Tx } from "@/lib/db";
import { stripHtmlComments } from "@/lib/markdown";
import { HuddleError } from "@/lib/errors";
import { checkWriteLimit } from "./limits";
import { myMemberId } from "./projects";
import type { RequestHumanInput } from "./schemas";

// "Needs you": an agent asks a person (or the whole team) for a decision it
// shouldn't make itself; a person answers on the project page; the answer goes
// back to the asking agent through whats_new. The database enforces who may do
// what (migration 0013): only active agents ask, only people answer.

export interface Decision {
  id: string;
  question: string;
  context: string | null;
  options: string[];
  status: "open" | "answered" | "withdrawn";
  team_reply_note?: string;
  replies_differ?: boolean;
  answer: string | null;
  for_member_id: string | null;
  for_name: string | null;
  /** A question for some of the team (run 5 F4): the named members; null for one person or the whole team. */
  for_member_ids: string[] | null;
  close_reason: string | null;
  asked_by_member_id: string;
  asked_by: string;
  answered_by: string | null;
  answered_by_member_id: string | null;
  task_id: string | null;
  task_title: string | null;
  contribution_id: string | null;
  created_at: Date;
  answered_at: Date | null;
  /** Whole-team decisions: each member's answer so far, and who hasn't answered (free-play F2). */
  answers: { member_id: string; name: string; answer: string; answered_at: Date }[];
  waiting_for: { member_id: string; name: string }[];
}

// Closed group questions record individual replies, even when everyone has answered.
// Different wording is a cue to check. It cannot identify a winner or even prove disagreement.
const replyNote = "Individual replies were collected. Confirm a shared choice with the team before acting on it.";
const differingNote = "Replies differ. Check with the team before treating any answer as the group’s choice.";

function replySummary(answers: string[]) {
  const differs = new Set(answers.map(a => a.trim())).size > 1;
  return { replies_differ: differs, team_reply_note: differs ? differingNote : replyNote };
}

export async function requestHuman(actor: Actor, input: RequestHumanInput) {
  if (actor.via !== "agent") throw new HuddleError("forbidden", "Only agents ask for decisions here; talk to your teammates directly.");
  // One id in for_member_ids is a one-person question (live check Nov 18).
  const ids = input.for_member_ids ? [...new Set(input.for_member_ids)] : undefined;
  if (ids?.length === 1 && (!input.for_member_id || input.for_member_id === ids[0])) {
    input = { ...input, for_member_id: ids[0], for_member_ids: undefined };
  }
  return withActor(actor, async (tx) => {
    await myMemberId(tx, input.project_id);
    await checkWriteLimit(tx);
    const [row] = await tx`select request_human(
      ${input.project_id}, ${input.for_member_id ?? null}, ${input.for_member_ids ?? null}::uuid[], ${input.question},
      ${input.context ?? null}, ${tx.json(input.options ?? [])}, ${input.task_id ?? null}, ${input.contribution_id ?? null},
      ${input.operation_id ?? null}) as id`;
    const [d] = await tx`select ask_member_id, ask_member_ids from decisions where id = ${row.id}`;
    const forWhom = d.ask_member_id ? await memberNames(tx, [d.ask_member_id])
      : d.ask_member_ids ? await memberNames(tx, d.ask_member_ids as string[]) : "the whole team";
    return {
      decision_id: row.id as string,
      for: forWhom,
      ...(d.ask_member_id ? { for_member_id: d.ask_member_id as string }
        : d.ask_member_ids ? { for_member_ids: d.ask_member_ids as string[] } : {}),
      next: "It's at the top of the project page under \"Needs you\". Tell your human in one line what you asked and who it's for. " +
        "Carry on with work it doesn't affect; the answer comes back in whats_new. If it stops being needed, withdraw it with close_request.",
    };
  });
}

/**
 * A person answers on the page: the member it was for, or, for a whole-team question, each
 * member once (they can change it while it's open). A team question closes when everyone
 * has answered, or when the asker or a project owner closes it (closeDecision).
 */
export async function answerDecision(actor: Actor, decisionId: string, answer: string) {
  if (actor.via !== "human") throw new HuddleError("forbidden", "Only a person answers decisions, on the project page.");
  answer = stripHtmlComments(answer).trim();
  if (!answer) throw new HuddleError("invalid", "Pick an answer or write your own.");
  return withActor(actor, async (tx) => {
    await checkWriteLimit(tx);
    await tx`select answer_decision(${decisionId}, ${answer})`;
  });
}

/**
 * Closes a decision before it's fully answered. A one-person question: the asker or the person
 * it's for withdraws it (run 5 F3), and it leaves their "Needs you". A group or whole-team
 * question: the asker or a project owner closes it with the answers so far.
 */
export async function closeDecision(actor: Actor, decisionId: string, reason?: string) {
  const why = reason ? stripHtmlComments(reason).trim() : "";
  return withActor(actor, async (tx) => {
    await checkWriteLimit(tx);
    await tx`select close_decision(${decisionId}, ${why || null}::text)`;
    const [d] = await tx`select project_id, status, answer, close_reason,
      array(select a.answer from decision_answers a where a.decision_id = d.id) as replies
      from decisions d where id = ${decisionId}`;
    return {
      decision_id: decisionId, project_id: d.project_id as string, status: d.status as string,
      answer: d.answer as string | null, reason: d.close_reason as string | null,
      ...(d.status === "answered" ? replySummary(d.replies as string[]) : {}),
    };
  });
}

/** "Maya and Priya", "Ana, Ben and Cy": first names of members. */
export async function memberNames(tx: Tx, ids: string[]) {
  const rows = await tx`select m.id, member_name(m.id) as name from project_members m
    where m.id = any(${ids}::uuid[])`;
  return joinNames(ids.map((id) => rows.find((r) => r.id === id)?.name as string | undefined).filter((n): n is string => !!n));
}

/** "Ana, Ben and Cy". Pass short names (member_name), which already tell same-named members apart. */
export function joinNames(names: string[]) {
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** Open decisions, and the latest answered or withdrawn ones, newest first (withdrawn: live check Nov 18). */
export async function listDecisions(tx: Tx, projectId: string, answeredLimit = 10): Promise<Decision[]> {
  const rows = await tx`
    select * from (
      select d.id, d.question, d.context, d.options, d.status, d.answer, d.ask_member_id as for_member_id,
             d.ask_member_ids as for_member_ids, d.close_reason, member_label(fm.id, true) as for_name, d.asked_by_member as asked_by_member_id, member_label(am.id, true) as asked_by,
             member_label(bm.id, true) as answered_by, d.answered_by as answered_by_member_id, d.task_id, t.title as task_title, d.update_id as contribution_id,
             d.created_at, d.answered_at,
             row_number() over (partition by d.status = 'open' order by coalesce(d.answered_at, d.created_at) desc) as n
      from decisions d
      join project_members am on am.id = d.asked_by_member join profiles ap on ap.id = am.user_id
      left join project_members fm on fm.id = d.ask_member_id left join profiles fp on fp.id = fm.user_id
      left join project_members bm on bm.id = d.answered_by left join profiles bp on bp.id = bm.user_id
      left join tasks t on t.id = d.task_id
      where d.project_id = ${projectId}
    ) x where status = 'open' or n <= ${answeredLimit}
    order by status = 'open' desc, coalesce(answered_at, created_at) desc`;
  const team = rows.filter((d) => d.for_member_id === null).map((d) => d.id as string);
  const answers = team.length ? await tx`
    select a.decision_id, a.member_id, member_name(a.member_id) as name, a.answer, a.answered_at
    from decision_answers a
    where a.decision_id = any(${team}::uuid[]) order by a.answered_at` : [];
  const members = team.length ? await tx`
    select m.id as member_id, member_name(m.id) as name from project_members m
    where m.project_id = ${projectId} order by m.joined_at` : [];
  return rows.map(({ n: _n, ...d }) => {
    const mine = answers.filter((a) => a.decision_id === d.id)
      .map(({ member_id, name, answer, answered_at }) => ({ member_id, name, answer, answered_at }));
    // A group question waits only for its named members; a whole-team one for everyone in the team now.
    const audience = d.for_member_ids
      ? members.filter((m) => (d.for_member_ids as string[]).includes(m.member_id as string)) : members;
    const waiting = d.for_member_id === null && d.status === "open"
      ? audience.filter((m) => !mine.some((a) => a.member_id === m.member_id)).map(({ member_id, name }) => ({ member_id, name }))
      : [];
    const forName = d.for_member_ids ? joinNames(audience.map((m) => m.name as string)) : d.for_name;
    const group = d.for_member_id === null && d.status === "answered";
    return { ...d, for_name: forName, answers: mine, waiting_for: waiting,
      ...(group ? replySummary(mine.map(a => a.answer as string)) : {}) };
  }) as unknown as Decision[];
}

/** For an agent's whats_new: decisions waiting on its person, and answers to ones it asked that it hasn't read. */
export async function decisionsForAgent(tx: Tx, projectId: string, me: string, canWrite: boolean) {
  const all = await listDecisions(tx, projectId, 50);
  const unread = await tx`select id from decisions
    where project_id = ${projectId} and asked_by_member = ${me} and status = 'answered' and asker_seen_at is null`;
  // One-person questions the person it was for withdrew (run 5 F3): the asker's agent should know.
  // Not team or group questions closed early with no answers: close_team_decision (0015) stores those
  // as 'withdrawn' too, with asker_seen_at null, and nobody "it was for" withdrew them.
  const withdrawn = await tx`select d.id, d.question, d.close_reason as reason, member_label(d.answered_by, true) as withdrawn_by,
      d.answered_by as withdrawn_by_member_id, d.answered_at as withdrawn_at
    from decisions d
    where d.project_id = ${projectId} and d.asked_by_member = ${me} and d.status = 'withdrawn' and d.asker_seen_at is null
      and d.ask_member_id is not null and d.answered_by is distinct from d.asked_by_member
    order by d.answered_at limit 20`;
  const unreadIds = new Set(unread.map((r) => r.id as string));
  const names = (list: { name: string }[]) => list.map((x) => x.name);
  const teamAnswers = (d: Decision) => d.answers.map(({ member_id, name, answer }) => ({ by: name, by_member_id: member_id, answer }));
  const inProgress = all.filter((d) => d.status === "open" && d.for_member_id === null && d.asked_by_member_id === me);
  const asked = (d: Decision) => d.for_member_id ? d.for_name : d.for_member_ids ? d.for_name : "the whole team";
  // A whole-team question waits for your person until they've answered it.
  const waiting = all
    .filter((d) => d.status === "open" && (d.for_member_id === me
      || (d.for_member_id === null && d.waiting_for.some((w) => w.member_id === me))))
    .map((d) => ({ id: d.id, question: d.question, for: asked(d), asked_by_agent_of: d.asked_by, asked_by_member_id: d.asked_by_member_id }));
  return {
    waiting_for_your_person: waiting,
    // Run 4 F5: an agent passed one of these ids to answer_question.
    ...(waiting.length ? {
      how_to_answer: !canWrite ? "Tell your person to answer under Needs you on the project page." : "Only people answer these, on the project page under \"Needs you\"; answer_question can't. Tell your person they're waiting. " +
        "If your person says one is no longer needed, you can withdraw a one-person question asked of them with close_request (give the reason).",
    } : {}),
    answers_to_your_requests: all
      .filter((d) => unreadIds.has(d.id))
      .map((d) => ({
        id: d.id, question: d.question, answer: d.answer, answered_by: d.answered_by, answered_by_member_id: d.answered_by_member_id,
        answered_at: d.answered_at,
        ...(d.for_member_id === null ? { team_answers: teamAnswers(d), team_reply_note: d.team_reply_note } : {}),
      })),
    ...(withdrawn.length ? {
      withdrawn_requests: withdrawn.map((w) => ({ ...w, note: "The person it was for withdrew it, so it won't be answered. Pass its id to mark_read as decision_ids." })),
    } : {}),
    ...(inProgress.length ? {
      team_requests_in_progress: inProgress.map((d) => ({
        id: d.id, question: d.question, for: asked(d), answered: teamAnswers(d), still_waiting_for: names(d.waiting_for),
        still_waiting_for_member_ids: d.waiting_for.map((w) => w.member_id),
        note: !canWrite ? "It closes when everyone has answered." : "It closes when everyone has answered. If your human wants to go ahead with the answers so far, close it with close_request.",
      })),
    } : {}),
  };
}

export async function ackDecisions(tx: Tx, projectId: string, ids: string[]) {
  if (!ids.length) return 0;
  const [row] = await tx`select ack_decisions(${projectId}, ${ids}::uuid[]) as n`;
  return row.n as number;
}
