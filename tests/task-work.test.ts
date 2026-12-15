import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { closeDb } from "@/lib/db";
import { askQuestion, getContribution, listContributions, postContribution } from "@/services/handoff";
import {
  acceptInvite, answerTaskOffer, createInvite, createProject, createTask,
  getProject, offerTask, setTaskState,
} from "@/services/projects";
import { forYou } from "@/services/for-you";
import { getTaskWork } from "@/services/task-work";
import { makePerson, superuser, useTestDb } from "./helpers";

beforeAll(useTestDb);
afterAll(async () => {
  await closeDb();
  await superuser.end();
});

async function setup() {
  const ana = await makePerson("Ana");
  const ben = await makePerson("Ben");
  const project = await createProject(ana.human, "Open Mic Night");
  await acceptInvite(ben.human, await createInvite(ana.human, project));
  const { my_member_id: anaId } = await getProject(ana.human, project);
  const { my_member_id: benId } = await getProject(ben.human, project);
  const task = await createTask(ben.human, project, {
    title: "Poster", description: "Make a **printable** poster.", ownerMemberId: benId,
  });
  return { ana, ben, project, anaId, benId, task, common: { project_id: project, based_on_version: 1 } };
}

it("keeps the previous owner's draft beyond the feed and only includes five other teammate summaries", async () => {
  const { ana, ben, project, anaId, benId, task, common } = await setup();
  const first = await postContribution(ben.human, { ...common, task_id: task, summary: "Initial design" });
  const draft = await postContribution(ben.human, {
    ...common, replaces_contribution_id: first.contribution_id, summary: "Print draft", details_md: "**Friday** 8 PM",
    rationale: "Doors open at 8.", uncertainty: "Venue may change.", next_step: "Check with Ana.",
    evidence: [{ title: "Schedule", url: "https://example.org/show", note: "Friday" }],
  });
  await offerTask(ben.human, task, anaId);
  await expect(getTaskWork(ana.human, project, task)).rejects.toMatchObject({ code: "not_found" });
  await answerTaskOffer(ana.human, task, true);
  await expect(getTaskWork(ben.human, project, task)).rejects.toMatchObject({ code: "not_found" });
  await expect(postContribution(ben.human, { ...common, task_id: task, summary: "Stale draft" },
    { requireOpenTask: true })).rejects.toMatchObject({ code: "not_found" });
  for (let i = 1; i <= 21; i++) {
    await postContribution(ben.agent, { ...common, summary: "Venue update " + i, details_md: "Team notes" });
  }
  await postContribution(ana.agent, { ...common, summary: "My own off-task post" });
  await askQuestion(ana.human, {
    project_id: project, to_member_id: benId,
    contribution_id: draft.contribution_id, question: "Private question about the draft",
  });
  const work = await getTaskWork(ana.human, project, task);
  expect(work.task).toEqual({ title: "Poster", state: "accepted", description: "Make a **printable** poster." });
  expect(work.latest).toEqual({
    id: draft.contribution_id, sourceId: null, author: "Ben", byAgent: false, taskTitle: "Poster", summary: "Print draft",
    details: "**Friday** 8 PM", rationale: "Doors open at 8.", uncertainty: "Venue may change.",
    nextStep: "Check with Ana.", planVersion: 1, createdAt: expect.stringMatching(/Z$/),
    evidence: [{ title: "Schedule", url: "https://example.org/show", note: "Friday" }],
  });
  expect(work.source).toMatchObject({
    author: "Ben", byAgent: true, taskTitle: null, summary: "Venue update 21", details: "Team notes",
    nextStep: null, rationale: null, uncertainty: null, evidence: [],
  });
  expect(work.recent).toEqual([20, 19, 18, 17, 16].map(i => ({
    id: expect.any(String), author: "Ben", byAgent: true, taskTitle: null, summary: "Venue update " + i,
    planVersion: 1, createdAt: expect.stringMatching(/Z$/),
  })));
  expect(JSON.stringify(work)).not.toContain("Private question");
});

it("follows the selected post through corrections and never duplicates the task draft", async () => {
  const { ana, ben, project, anaId, task, common } = await setup();
  const venue = await createTask(ana.human, project, { title: "Venue", ownerMemberId: anaId });
  const old = await postContribution(ana.human, { ...common, task_id: venue, summary: "The Quad" });
  const interim = await postContribution(ana.agent, {
    ...common, summary: "Rain forecast", replaces_contribution_id: old.contribution_id,
  });
  const current = await postContribution(ana.agent, {
    ...common, summary: "Main Hall", replaces_contribution_id: interim.contribution_id,
  });
  const other = await postContribution(ana.human, { ...common, summary: "Sound check" });
  const poster = await postContribution(ben.human, { ...common, task_id: task, summary: "Poster draft" });
  const work = await getTaskWork(ben.human, project, task, old.contribution_id);
  expect(work.source).toMatchObject({ id: current.contribution_id, taskTitle: "Venue", byAgent: true });
  expect(work.latest?.id).toBe(poster.contribution_id);
  expect(work.recent.map(p => p.id)).toEqual([other.contribution_id]);
  expect((await getTaskWork(ben.human, project, task, poster.contribution_id)).source).toBeNull();
  // A corrupt replacement cycle has no current version. Don't fall back to unrelated work.
  await superuser`insert into events (project_id, actor_member_id, actor_via, type, subject_id, data)
    values (${project}, ${anaId}, 'human', 'contribution_replaces', ${old.contribution_id},
            ${superuser.json({ replaces: current.contribution_id })})`;
  await expect(getTaskWork(ben.human, project, task, old.contribution_id)).rejects.toMatchObject({ code: "not_found" });
});

it("requires a human active owner and scopes both the task and chosen source to one project", async () => {
  const { ana, ben, project, benId, task } = await setup();
  const other = await createProject(ben.human, "Different project");
  const foreign = await postContribution(ben.human, { project_id: other, based_on_version: 1, summary: "Outside" });
  await expect(postContribution(ben.human, { project_id: project, task_id: task, summary: "Bad source", based_on_version: 1 },
    { requireOpenTask: true, sourceId: foreign.contribution_id })).rejects.toMatchObject({ code: "not_found" });
  const outsider = await makePerson("Cy");
  const missing = { code: "not_found" };
  await expect(getTaskWork(outsider.human, project, task)).rejects.toMatchObject({ code: "not_member" });
  await expect(getTaskWork(ben.agent, project, task)).rejects.toMatchObject({ code: "not_member" });
  await expect(getTaskWork(ben.human, other, task)).rejects.toMatchObject(missing);
  await expect(getTaskWork(ben.human, project, randomUUID())).rejects.toMatchObject(missing);
  for (const source of [foreign.contribution_id, randomUUID(), "bad-id"]) {
    await expect(getTaskWork(ben.human, project, task, source)).rejects.toMatchObject(missing);
  }
  const proposed = await createTask(ana.human, project, { title: "Print", ownerMemberId: benId });
  await expect(getTaskWork(ben.human, project, proposed)).rejects.toMatchObject(missing);
  await setTaskState(ben.human, task, "in_progress");
  expect(await getTaskWork(ben.human, project, task)).toMatchObject({
    task: { state: "in_progress" }, latest: null, source: null, recent: [],
  });
  await setTaskState(ben.human, task, "done");
  await expect(getTaskWork(ben.human, project, task)).rejects.toMatchObject(missing);
});

it("keeps an exact source for readers and connected agents, even after a correction", async () => {
  const { ana, ben, project, task, common } = await setup();
  const source = await postContribution(ana.agent, { ...common, summary: "Survey" });
  const result = await postContribution(ben.human, { ...common, task_id: task, summary: "Poster" },
    { requireOpenTask: true, sourceId: source.contribution_id });
  await postContribution(ana.agent, { ...common, summary: "Correction", replaces_contribution_id: source.contribution_id });
  const link = { source_contribution_id: source.contribution_id };
  expect(await getContribution(ana.agent, result.contribution_id)).toMatchObject(link);
  expect((await listContributions(ana.human, project)).items.find(p => p.id === result.contribution_id)).toMatchObject(link);
  expect((await getTaskWork(ben.human, project, task)).latest?.sourceId).toBe(source.contribution_id);
});

it("keeps an earlier request visible with a correction warning in For you", async () => {
  const { ana, ben, project, common } = await setup();
  const old = await postContribution(ana.agent, { ...common, summary: "Old time", next_step: "Ben, use 7 PM." });
  expect((await forYou(ben.human, project, null)).mentions).toHaveLength(1);
  await postContribution(ana.agent, { ...common, summary: "New time", replaces_contribution_id: old.contribution_id });
  expect((await forYou(ben.human, project, null)).mentions).toMatchObject([{ id: old.contribution_id, replaced: true }]);
});
