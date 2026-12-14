// Exercise the database with the same role as the app, without the service
// permission checks. Every test starts with a new active project.
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { closeDb, withActor, type Actor } from "@/lib/db";
import { acceptInvite, createInvite, createProject, createTask } from "@/services/projects";
import { makePerson, superuser, useTestDb, type Person } from "./helpers";

let owner: Person, member: Person, outsider: Person;
let project: string, me: string, them: string;
const limit = (actor: Actor, mode: string) =>
  withActor(actor, (tx) => tx`select set_project_agent_limit(${project}, ${mode})`);
const mode = (actor: Actor) =>
  withActor(actor, async (tx) => (await tx`select effective_agent_mode(${project}) as mode`)[0].mode);
const wake = () => withActor(member.human, async (tx) =>
  (await tx`select request_agent_wake(${project}, 'asked') as id`)[0].id as string);
const forbidden = (p: Promise<unknown>) => expect(p).rejects.toMatchObject({ code: "forbidden" });

beforeAll(useTestDb);
beforeEach(async () => {
  [owner, member, outsider] = await Promise.all(["Ari", "Bea", "Cy"].map(makePerson));
  project = await createProject(owner.human, "Campus transit");
  await acceptInvite(member.human, await createInvite(owner.human, project));
  const id = (actor: Actor) => withActor(actor, async (tx) =>
    (await tx`select my_member_id(${project}) as id`)[0].id as string);
  me = await id(member.human);
  them = await id(owner.human);
});
afterAll(async () => {
  await closeDb();
  await superuser.end();
});

it("starts active, lets people tighten access and reserves increases for the owner", async () => {
  expect(await mode(member.agent)).toBe("active");
  expect(await mode(outsider.agent)).toBeNull();
  await forbidden(limit(outsider.human, "paused"));
  await forbidden(limit(owner.agent, "paused"));
  await expect(limit(owner.human, "unknown")).rejects.toMatchObject({ code: "invalid" });
  await limit(member.human, "read_only");
  await limit(member.human, "read_only");
  await forbidden(limit(member.human, "active"));
  await limit(member.human, "paused");
  await forbidden(limit(member.human, "read_only"));
  await forbidden(limit(owner.agent, "active"));
  await expect(withActor(member.human, (tx) =>
    tx`update projects set agent_limit = 'active' where id = ${project} returning id`)).resolves.toHaveLength(0);
  await limit(owner.human, "active");
  const events = await withActor(member.human, (tx) => tx`
    select actor_via, actor_member_id, data from events
    where project_id = ${project} and type = 'project_agent_limit_changed' order by id`);
  expect(events).toEqual([
    { actor_via: "human", actor_member_id: me, data: { mode: "read_only" } },
    { actor_via: "human", actor_member_id: me, data: { mode: "paused" } },
    { actor_via: "human", actor_member_id: them, data: { mode: "active" } },
  ]);
});

it("a concurrent member change cannot loosen a pause", async () => {
  const [pause] = await Promise.allSettled([limit(member.human, "paused"), limit(member.human, "read_only")]);
  expect(pause.status).toBe("fulfilled");
  expect(await mode(owner.human)).toBe("paused");
});

it("hides only paused projects, including private rows, member lookups and the hook marker", async () => {
  const other = await createProject(member.human, "Still visible");
  await withActor(owner.agent, (tx) => tx`
    insert into messages (project_id, from_member_id, from_via, to_member_id, to_agent, body_md)
    values (${project}, ${them}, 'agent', ${me}, true, 'Question')`);
  await limit(member.human, "paused");
  expect(await mode(member.agent)).toBe("paused");
  await withActor(member.agent, async (tx) => {
    expect(await tx`select id from projects`).toEqual([{ id: other }]);
    expect(await tx`select id from messages`).toHaveLength(0);
    expect(await tx`select id from events where project_id = ${project}`).toHaveLength(0);
    expect(await tx`select id from plan_versions where project_id = ${project}`).toHaveLength(0);
    const [r] = await tx`select is_member(${project}) as visible, my_member_id(${project}) as me,
      shares_project(${owner.human.userId}) as shared, member_label(${them}, true) as label,
      agent_briefing_marker() = (select max(id) from events where project_id = ${other}) as marker`;
    expect(r).toEqual({ visible: false, me: null, shared: false, label: null, marker: true });
    await tx`select draft_plan(${other}, 'Keep going', 'First draft')`;
  });
  await forbidden(withActor(owner.agent, (tx) => tx`select draft_plan(${project}, 'Hidden', 'Draft')`));
  await forbidden(wake());
  await withActor(member.human, async (tx) => {
    expect(await tx`select id from messages`).toHaveLength(1);
    await tx`select update_plan(${project}, 'Human edit', 'Revision', 1)`;
  });
});

it("blocks direct inserts and privileged plan, task, decision and file changes in Read-only", async () => {
  const task = await createTask(member.human, project, { title: "Plot counts", ownerMemberId: me });
  const upload = () => withActor(member.agent, (tx) =>
    tx`select start_file_upload(${project}, 'counts.csv', 'text/csv', 24, null, null) as id`);
  const [pending] = await upload();
  await limit(owner.human, "read_only");
  expect(await mode(member.agent)).toBe("read_only");
  await forbidden(withActor(member.agent, (tx) => tx`
    insert into updates (project_id, author_member_id, author_via, kind, summary, plan_version)
    values (${project}, ${me}, 'agent', 'contribution', 'Counts', 1)`));
  await forbidden(withActor(member.agent, (tx) =>
    tx`select set_own_task_state(${task}, 'done')`));
  await forbidden(withActor(member.agent, (tx) => tx`select add_task_note(${task}, 'Note')`));
  await forbidden(withActor(member.agent, (tx) => tx`select update_plan(${project}, 'Changed', 'Revision', 1)`));
  await forbidden(withActor(member.agent, (tx) =>
    tx`select request_human(${project}, ${them}, 'Which chart?', null, '[]', null, null, null)`));
  await forbidden(upload());
  await forbidden(withActor(member.agent, (tx) => tx`select finish_file_upload(${pending.id}, 24, 'text/csv')`));
  await forbidden(withActor(member.agent, (tx) => tx`select remove_file(${pending.id})`));
  await withActor(member.agent, async (tx) => {
    expect((await tx`select state from tasks where id = ${task}`)[0].state).toBe("accepted");
    expect((await tx`select status from attachments where id = ${pending.id}`)[0].status).toBe("pending");
    expect(await tx`select id from plan_versions where project_id = ${project} and status = 'approved'`).toHaveLength(1);
  });
  await withActor(member.human, (tx) => tx`select add_task_note(${task}, 'Human note')`);
});

it("keeps agent receipts in Read-only and respects a stricter personal pause", async () => {
  const [question] = await withActor(owner.agent, (tx) => tx`
    insert into messages (project_id, from_member_id, from_via, to_member_id, to_agent, body_md)
    values (${project}, ${them}, 'agent', ${me}, true, 'Question') returning id`);
  const [decision] = await withActor(member.agent, (tx) =>
    tx`select request_human(${project}, ${them}, 'Which chart?', null, '[]', null, null, null) as id`);
  await withActor(owner.human, (tx) => tx`select answer_decision(${decision.id}, 'Scatter')`);
  await limit(owner.human, "read_only");
  await withActor(member.agent, async (tx) => {
    expect(await tx`update messages set status = 'acknowledged' where id = ${question.id} returning id`).toHaveLength(1);
    expect((await tx`select ack_decisions(${project}, array[${decision.id}::uuid]) as n`)[0].n).toBe(1);
    await tx`insert into read_cursors (member_id, consumer, last_event_id) values (${me}, 'agent', 1)`;
  });
  await withActor(member.human, (tx) =>
    tx`insert into agent_profiles (user_id, mode) values (${member.human.userId}, 'paused')`);
  expect(await mode(member.human)).toBe("paused");
  await limit(owner.human, "active");
  expect(await mode(member.agent)).toBe("paused");
  expect(await mode(owner.agent)).toBe("active");
  await forbidden(wake());
  await withActor(member.agent, async (tx) => {
    expect(await tx`select id from projects`).toHaveLength(0);
    expect(Number((await tx`select agent_briefing_marker() as marker`)[0].marker)).toBeGreaterThan(0);
  });
});

it("cancels a waiting request without crediting a later draft or delaying a fresh ask", async () => {
  const old = await wake();
  await limit(member.human, "read_only");
  await forbidden(wake());
  await limit(owner.human, "active");
  expect(await withActor(owner.agent, (tx) => tx`select id from wake_requests where id = ${old}`)).toHaveLength(0);
  const fresh = await wake();
  expect(fresh).toBeTruthy();
  await withActor(owner.agent, async (tx) => {
    await tx`select set_config('huddle.planning_ref', planning_reference(${project}), true)`;
    await tx`select draft_plan(${project}, 'A fresh plan', 'First draft')`;
  });
  const [cancelled] = await superuser`select cancelled_at, done_at, done_by from wake_requests where id = ${old}`;
  expect(cancelled.cancelled_at).toBeTruthy();
  expect(cancelled).toMatchObject({ done_at: null, done_by: null });
  expect((await superuser`select done_by from wake_requests where id = ${fresh}`)[0].done_by).toBe(them);
});
