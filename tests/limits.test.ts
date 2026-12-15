// Write limits: 60 changes a minute and 600 a day per person, agent included.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb } from "@/lib/db";
import { postContribution } from "@/services/handoff";
import { acceptInvite, createInvite, createProject, createTask, getProject } from "@/services/projects";
import { makePerson, superuser, useTestDb, type Person } from "./helpers";

let ana: Person, ben: Person, cai: Person;
let projectId: string;

/** Adds `count` past changes by `p`, as if they had made them `ago`. */
async function seedChanges(p: Person, count: number, ago = "0 seconds") {
  const view = await getProject(p.human, projectId);
  await superuser`
    insert into events (project_id, actor_member_id, actor_via, type, at)
    select ${projectId}, ${view.my_member_id}, 'agent', 'seeded', now() - ${ago}::interval
    from generate_series(1, ${count})`;
}

const post = (p: Person, summary: string, operation_id?: string) =>
  postContribution(p.agent, { project_id: projectId, summary, based_on_version: 1, operation_id });

beforeAll(async () => {
  await useTestDb();
  [ana, ben, cai] = await Promise.all(["Ana", "Ben", "Cai"].map(makePerson));
  projectId = await createProject(ana.human, "Busy project"); // Ana's 1st change
  for (const p of [ben, cai]) await acceptInvite(p.human, await createInvite(ana.human, projectId)); // 1 each
});

afterAll(async () => {
  await closeDb();
  await superuser.end();
});

describe("write limits", () => {
  it("allows the 60th change in a minute and refuses the 61st, for the person and their agent", async () => {
    await seedChanges(ana, 58);
    await post(ana, "the 60th change");
    await expect(post(ana, "the 61st change")).rejects.toMatchObject({
      code: "rate_limited", message: expect.stringContaining("Wait a minute"),
    });
    await expect(createTask(ana.human, projectId, { title: "Also refused" })).rejects.toMatchObject({ code: "rate_limited" });
  });

  it("doesn't limit teammates", async () => {
    await expect(post(ben, "Ben is fine")).resolves.toMatchObject({ duplicate: false });
  });

  it("returns a retried change instead of refusing it", async () => {
    const first = await post(ben, "with id", "op-1");
    await seedChanges(ben, 60);
    await expect(post(ben, "with id", "op-1")).resolves.toMatchObject({ contribution_id: first.contribution_id, duplicate: true });
    await expect(post(ben, "new one")).rejects.toMatchObject({ code: "rate_limited" });
  });

  it("refuses changes after 600 in a day", async () => {
    await seedChanges(cai, 599, "2 hours");
    await expect(post(cai, "too many today")).rejects.toMatchObject({
      code: "rate_limited", message: expect.stringContaining("tomorrow"),
    });
  });
});

describe("the limit check's query", () => {
  it("uses the indexes rather than scanning every event", async () => {
    await superuser`analyze events`;
    await superuser`analyze project_members`;
    const [{ id: userId }] = await superuser`select user_id as id from project_members limit 1`;
    const plan = await superuser.begin(async (tx) => {
      await tx`set local enable_seqscan = off`;
      return tx.unsafe(`
        explain select count(*) from events e join project_members m on m.id = e.actor_member_id
        where m.user_id = '${userId}' and e.at > now() - interval '1 day'`);
    });
    const text = plan.map((r) => r["QUERY PLAN"]).join("\n");
    expect(text).toContain("events_actor_at");
    expect(text).toContain("project_members_user");
  });
});
