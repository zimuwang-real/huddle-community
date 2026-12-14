import { afterAll, beforeAll, expect, it } from "vitest";
import { closeDb } from "@/lib/db";
import { setProjectAgentLimit } from "@/services/agents";
import { forYou } from "@/services/for-you";
import { postContribution } from "@/services/handoff";
import { acceptInvite, addTaskNote, createInvite, createProject, createTask, getProject, setTaskState } from "@/services/projects";
import { manageTaskCheck, taskEvidence } from "@/services/task-evidence";
import { makePerson, superuser, useTestDb } from "./helpers";

beforeAll(useTestDb);
afterAll(async () => {
  await closeDb();
  await superuser.end();
});

async function setup() {
  const ana = (await makePerson("Ana")).human;
  const ben = (await makePerson("Ben")).human;
  const project = await createProject(ana, "Bus report");
  await acceptInvite(ben, await createInvite(ana, project));
  const { my_member_id } = await getProject(ben, project);
  const task = await createTask(ben, project, { title: "Slide 3", ownerMemberId: my_member_id });
  const source = (await postContribution(ana, {
    project_id: project, based_on_version: 1, summary: "Extra service last week",
  })).contribution_id;
  const note = (await addTaskNote(ana, task, "Check the chart.", source, project)).note_id;
  return { ana, ben, project, task, source, note };
}

it("a flag stays with finished work through visits and later notes, without any agent", async () => {
  const { ana, ben, project, task, source, note } = await setup();
  await setProjectAgentLimit(ana, project, "paused");
  await setTaskState(ben, task, "done");
  for (let i = 0; i < 4; i++) await addTaskNote(ana, task, "More context " + i);
  const flags = async () => (await forYou(ben, project, new Date())).flags;
  expect(await flags()).toMatchObject([{ id: note, waiting: false, answered: false }]);
  expect((await forYou(ana, project, null)).flags).toHaveLength(0);
  expect((await getProject(ben, project)).tasks[0].notes).toContainEqual(
    expect.objectContaining({ id: note, source_contribution_id: source }),
  );
  expect((await taskEvidence(ben, project, note))?.note).toMatchObject({ state: "done", mine: true, mode: "paused" });
  await manageTaskCheck(ben, project, note, "review");
  expect(await flags()).toHaveLength(0);
  expect((await taskEvidence(ana, project, note))?.note).toMatchObject({ reviewer: "Ben", state: "done" });
  await manageTaskCheck(ben, project, note, "reopen");
  expect(await flags()).toMatchObject([{ id: note }]);
});

it("compares the latest revisions while retaining the exact finding and enforcing project membership", async () => {
  const { ana, ben, project, task, source, note } = await setup();
  const common = { project_id: project, based_on_version: 1 };
  const first = await postContribution(ana, { ...common, summary: "Free rides on game days", replaces_contribution_id: source });
  const last = await postContribution(ana, {
    ...common, summary: "Only Friday had a game.", replaces_contribution_id: first.contribution_id,
  });
  const oldWork = await postContribution(ben, { ...common, task_id: task, summary: "Draft weekly results" });
  const latest = await postContribution(ben, {
    ...common, summary: "Weekday averages", replaces_contribution_id: oldWork.contribution_id,
  });
  const sameTask = await postContribution(ana, {
    ...common, task_id: task, summary: "Friday tickets included travel.", replaces_contribution_id: last.contribution_id,
  });
  await postContribution(ben, { ...common, summary: "Unrelated proposal" });
  expect(await taskEvidence(ben, project, note)).toMatchObject({
    source: { id: source }, replacement: { id: sameTask.contribution_id }, work: { id: latest.contribution_id },
  });
  const other = await createProject(ben, "Another project");
  expect(await taskEvidence(ben, other, note)).toBeNull();
  expect(await taskEvidence((await makePerson("Cy")).human, project, note)).toBeNull();
  await expect(addTaskNote(ben, task, "Wrong project", source, other)).rejects.toMatchObject({ code: "not_found" });
});
