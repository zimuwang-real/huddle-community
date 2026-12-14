// Exercise the evidence RPCs with the app's database role, bypassing its UI and services.
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { closeDb, withActor, type Actor } from "@/lib/db";
import { saveAgentProfile, setProjectAgentLimit } from "@/services/agents";
import { postContribution } from "@/services/handoff";
import { acceptInvite, answerTaskOffer, createInvite, createProject, createTask, myMemberId, offerTask, setTaskState } from "@/services/projects";
import { makePerson, superuser, useTestDb, type Person } from "./helpers";

let ana: Person, ben: Person, cy: Person;
let project: string, task: string, source: string, anaId: string, benId: string;
const link = (actor: Actor, contribution = source, note = "Recheck the chart on slide 3.", taskId = task) =>
  withActor(actor, async (tx) =>
    (await tx`select link_task_evidence(${taskId}, ${note}, ${contribution}) as id`)[0].id as string);
const manage = (actor: Actor, id: string, action: string) =>
  withActor(actor, (tx) => tx`select manage_task_check(${id}, ${action})`);
const answer = (actor: Actor, token: string, text = "Exclude Friday from the regular service chart.") =>
  withActor(actor, (tx) => tx`select answer_task_check(${token}, ${text})`);
const read = (id: string) => withActor(ben.human, async (tx) =>
  (await tx`select * from task_notes where id = ${id}`)[0]);
async function ask(id: string) {
  await manage(ben.human, id, "ask");
  const token = (await read(id)).check_id;
  expect(token).toBeTruthy();
  return token as string;
}

beforeAll(useTestDb);
beforeEach(async () => {
  [ana, ben, cy] = await Promise.all(["Ana", "Ben", "Cy"].map(makePerson));
  project = await createProject(ana.human, "Campus bus study");
  await acceptInvite(ben.human, await createInvite(ana.human, project));
  anaId = await withActor(ana.human, (tx) => myMemberId(tx, project));
  benId = await withActor(ben.human, (tx) => myMemberId(tx, project));
  task = await createTask(ben.human, project, { title: "Ridership chart", ownerMemberId: benId });
  source = (await postContribution(ana.agent, {
    project_id: project, summary: "Friday had free rides.", based_on_version: 1,
  })).contribution_id;
});
afterAll(async () => {
  await closeDb();
  await superuser.end();
});

it("links an assigned task once, including after completion, without touching the task", async () => {
  await setTaskState(ben.human, task, "done");
  const [id, duplicate] = await Promise.all([link(ana.agent), link(ana.agent)]);
  expect(duplicate).toBe(id);
  await expect(link(ana.agent, source, "A different question.")).rejects.toMatchObject({ code: "conflict" });
  await expect(link(ben.human)).rejects.toMatchObject({ code: "conflict" });
  expect(await read(id)).toMatchObject({
    source_contribution_id: source, member_id: anaId, via: "agent", check_id: null, reviewed_at: null,
  });
  const events = await withActor(ben.human, (tx) => tx`
    select data from events where type = 'task_note_added' and subject_id = ${task}`);
  expect(events).toMatchObject([{ data: { note_id: id, owner_member_id: benId, source_contribution_id: source } }]);
  expect((await superuser`select state from tasks where id = ${task}`)[0].state).toBe("done");
  await expect(withActor(ana.human, (tx) => tx`update task_notes set reviewed_at = now() where id = ${id}`))
    .rejects.toMatchObject({ code: "forbidden" });
  await expect(withActor(ana.agent, (tx) => tx`
    insert into events (project_id, actor_member_id, actor_via, type, subject_id)
      values (${project}, ${anaId}, 'agent', 'task_check_requested', ${id})`)).rejects.toMatchObject({ code: "forbidden" });
  expect(await withActor(cy.human, (tx) => tx`select * from task_notes where id = ${id}`)).toHaveLength(0);
});

it("rejects unrelated, superseded or invalid evidence and keeps ordinary notes separate", async () => {
  const other = await createProject(ana.human, "Other course");
  const foreign = await postContribution(ana.agent, { project_id: other, summary: "Not for Ben.", based_on_version: 1 });
  await expect(link(cy.human)).rejects.toMatchObject({ code: "not_found" });
  await expect(link(ana.human, foreign.contribution_id)).rejects.toMatchObject({ code: "invalid" });
  await expect(link(ana.human, source, " ")).rejects.toMatchObject({ code: "invalid" });
  await expect(link(ana.human, source, "x".repeat(501))).rejects.toMatchObject({ code: "invalid" });
  const free = await createTask(ben.human, project, { title: "Unassigned" });
  await expect(link(ana.human, source, "Check", free)).rejects.toMatchObject({ code: "invalid" });
  const [plain] = await withActor(ana.human, (tx) => tx`select add_task_note(${task}, 'Reminder') as id`);
  await expect(manage(ben.human, plain.id, "ask")).rejects.toMatchObject({ code: "not_found" });
  await postContribution(ana.agent, {
    project_id: project, summary: "Only evening rides were free.", replaces_contribution_id: source, based_on_version: 1,
  });
  await expect(link(ana.human)).rejects.toMatchObject({ code: "conflict" });
});

it("reserves review for the human owner, and records one attributable answer from their agent", async () => {
  const id = await link(ana.human);
  for (const action of ["ask", "cancel", "review", "reopen"]) {
    for (const actor of [ana.human, ben.agent]) {
      await expect(manage(actor, id, action)).rejects.toMatchObject({ code: "forbidden" });
    }
  }
  const [token, retry] = await Promise.all([ask(id), ask(id)]);
  expect(retry).toBe(token);
  await expect(answer(ben.human, token)).rejects.toMatchObject({ code: "forbidden" });
  await expect(answer(ana.agent, token)).rejects.toMatchObject({ code: "forbidden" });
  for (const bad of ["   ", "x".repeat(2001)]) {
    await expect(answer(ben.agent, token, bad)).rejects.toMatchObject({ code: "invalid" });
  }
  const results = await Promise.allSettled([answer(ben.agent, token), answer(ben.agent, token)]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  await expect(manage(ben.human, id, "ask")).rejects.toMatchObject({ code: "conflict" });
  await manage(ben.human, id, "review");
  expect(await read(id)).toMatchObject({ check_requested_by: benId, reviewed_by: benId, check_id: token });
  await manage(ben.human, id, "reopen");
  expect(await read(id)).toMatchObject({ check_result: "Exclude Friday from the regular service chart.", reviewed_at: null });
  const events = await withActor(ana.human, (tx) => tx`
    select type, actor_via, data from events where subject_id = ${id} order by id`);
  expect(events).toMatchObject([
    { type: "task_check_requested", actor_via: "human", data: { task_id: task, check_id: token, owner_member_id: benId } },
    { type: "task_check_answered", actor_via: "agent" },
    { type: "task_check_reviewed", actor_via: "human" },
    { type: "task_check_reopened", actor_via: "human" },
  ]);
});

it("cancel, review and re-ask never revive a stale request token", async () => {
  const id = await link(ana.human);
  const first = await ask(id);
  await manage(ben.human, id, "cancel");
  const second = await ask(id);
  expect(second).not.toBe(first);
  await expect(answer(ben.agent, first)).rejects.toMatchObject({ code: "conflict" });
  await manage(ben.human, id, "review");
  expect(await read(id)).toMatchObject({ check_id: null, reviewed_by: benId });
  await expect(manage(ben.human, id, "ask")).rejects.toMatchObject({ code: "conflict" });
  await manage(ben.human, id, "reopen");
  await expect(answer(ben.agent, second)).rejects.toMatchObject({ code: "conflict" });
});

it("tightening project or personal access retires pending requests, including during the first profile save", async () => {
  const id = await link(ana.human);
  const first = await ask(id);
  const personal = (mode: string) => saveAgentProfile(ben.human, { name: "Ben's agent", about: "", mode });
  await personal("paused");
  expect(await read(id)).toMatchObject({ check_id: null, check_requested_by: null, check_requested_at: null });
  await expect(manage(ben.human, id, "ask")).rejects.toMatchObject({ code: "forbidden" });
  await personal("active");
  await expect(answer(ben.agent, first)).rejects.toMatchObject({ code: "conflict" });
  const second = await ask(id);
  await setProjectAgentLimit(ben.human, project, "read_only");
  await expect(link(ana.agent)).rejects.toMatchObject({ code: "forbidden" });
  await expect(manage(ben.human, id, "ask")).rejects.toMatchObject({ code: "forbidden" });
  await setProjectAgentLimit(ana.human, project, "active");
  await expect(answer(ben.agent, second)).rejects.toMatchObject({ code: "conflict" });
  const third = await ask(id);
  await answer(ben.agent, third);
  await personal("read_only");
  await setProjectAgentLimit(ana.human, project, "paused");
  await manage(ben.human, id, "review");
  expect(await read(id)).toMatchObject({ check_id: third, reviewed_by: benId });
});

it("a handoff or cancellation stops pending checks without handing authority to another agent", async () => {
  const id = await link(ana.human);
  const old = await ask(id);
  await offerTask(ben.human, task, anaId);
  await answerTaskOffer(ana.human, task, true);
  expect(await read(id)).toMatchObject({ check_id: null });
  for (const p of [ana, ben]) await expect(answer(p.agent, old)).rejects.toMatchObject({ code: "conflict" });
  await expect(manage(ben.human, id, "ask")).rejects.toMatchObject({ code: "forbidden" });
  await manage(ana.human, id, "ask");
  await setTaskState(ana.human, task, "cancelled");
  expect(await read(id)).toMatchObject({ check_id: null });
  await expect(manage(ana.human, id, "ask")).rejects.toMatchObject({ code: "conflict" });
  await expect(link(ana.human)).rejects.toMatchObject({ code: "invalid" });
});

it("prevents reopening a second review for the same source and task", async () => {
  const old = await link(ana.human);
  await manage(ben.human, old, "review");
  const next = await link(ana.human, source, "Check the caption as well.");
  await expect(manage(ben.human, old, "reopen")).rejects.toMatchObject({ code: "conflict" });
  expect((await read(next)).reviewed_at).toBeNull();
});
