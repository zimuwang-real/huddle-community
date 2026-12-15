// Database rules: privacy, human vs agent, no deletes, same-project links.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, withActor } from "@/lib/db";
import { HuddleError } from "@/lib/errors";
import {
  acceptInvite, createInvite, createProject, createTask, getProject, listProjects, savePlan,
} from "@/services/projects";
import { askQuestion, postContribution } from "@/services/handoff";
import { makePerson, superuser, useTestDb, type Person } from "./helpers";

let ana: Person, ben: Person, cai: Person, dee: Person;
let projectId: string;
let anaMember: string, benMember: string;

async function expectCode(p: Promise<unknown>, code: HuddleError["code"]) {
  await expect(p).rejects.toMatchObject({ code });
}

beforeAll(async () => {
  await useTestDb();
  [ana, ben, cai, dee] = await Promise.all(["Ana", "Ben", "Cai", "Dee"].map(makePerson));
  projectId = await createProject(ana.human, "Transit safety after dark");
  for (const p of [ben, cai]) await acceptInvite(p.human, await createInvite(ana.human, projectId));
  const view = await getProject(ana.human, projectId);
  anaMember = view.my_member_id;
  benMember = view.members.find((m) => m.name === "Ben")!.id;
});

afterAll(async () => {
  await closeDb();
  await superuser.end();
});

describe("membership and privacy", () => {
  it("lets members read the project and hides it from outsiders", async () => {
    const view = await getProject(ben.human, projectId);
    expect(view.members.map((m) => m.name)).toEqual(["Ana", "Ben", "Cai"]);
    expect(view.plan.version).toBe(1);
    expect(await listProjects(dee.human)).toHaveLength(0);
    await expectCode(getProject(dee.human, projectId), "not_member");
  });

  it("rejects reused, expired or made-up invite links", async () => {
    await expectCode(acceptInvite(dee.human, "not-a-real-token"), "not_found");
    const token = await createInvite(ana.human, projectId);
    await superuser`update invites set expires_at = now() - interval '1 minute'`;
    await expectCode(acceptInvite(dee.human, token), "not_found");
  });

  it("shows a question only to the people it's between", async () => {
    const { question_id } = await askQuestion(ana.agent, {
      project_id: projectId, to_member_id: benMember, question: "Which survey did you use?",
    });
    const visible = (p: Person) => withActor(p.human, (tx) => tx`select id from messages where id = ${question_id}`);
    expect(await visible(ana)).toHaveLength(1);
    expect(await visible(ben)).toHaveLength(1);
    expect(await visible(cai)).toHaveLength(0);
  });
});

describe("people vs agents", () => {
  it("only a person can change the plan or manage tasks", async () => {
    await expectCode(savePlan(ana.agent, projectId, "agent rewrite", "x"), "forbidden");
    await expectCode(createTask(ana.agent, projectId, { title: "agent task" }), "forbidden");
    expect(await savePlan(ana.human, projectId, "## Goal\nCompare weekday travel.", "Narrowed to weekdays")).toBe(2);
  });

  it("an agent can't post as if it were the person", async () => {
    const forged = withActor(ana.agent, (tx) => tx`
      insert into updates (project_id, author_member_id, author_via, kind, summary, plan_version)
      values (${projectId}, ${anaMember}, 'human', 'contribution', 'pretending to be Ana', 1)`);
    await expectCode(forged, "forbidden");
    const ok = await postContribution(ana.agent, { project_id: projectId, summary: "Real agent post", based_on_version: 2 });
    const [row] = await superuser`select author_via from updates where id = ${ok.contribution_id}`;
    expect(row.author_via).toBe("agent");
  });

  it("nobody can post as another member", async () => {
    const forged = withActor(ben.human, (tx) => tx`
      insert into updates (project_id, author_member_id, author_via, kind, summary, plan_version)
      values (${projectId}, ${anaMember}, 'human', 'contribution', 'pretending to be Ana', 1)`);
    await expectCode(forged, "forbidden");
  });

  it("a request without Huddle's actor label can read but not write", async () => {
    // Simulates someone calling the database API directly with their login token.
    const direct = superuser.begin(async (tx) => {
      await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: ben.human.userId, role: "authenticated" })}, true)`;
      await tx.unsafe("set local role authenticated");
      const read = await tx`select id from projects`;
      expect(read).toHaveLength(1);
      await tx`insert into updates (project_id, author_member_id, author_via, kind, summary, plan_version)
               values (${projectId}, ${benMember}, 'human', 'contribution', 'sneaky', 1)`;
    });
    await expect(direct).rejects.toThrow(/row-level security/);
  });
});

describe("integrity", () => {
  it("nothing can be deleted by members", async () => {
    await expectCode(withActor(ana.human, (tx) => tx`delete from updates where project_id = ${projectId}`), "forbidden");
    await expectCode(withActor(ana.human, (tx) => tx`delete from projects where id = ${projectId}`), "forbidden");
  });

  it("a recipient can mark a message handled but not rewrite it", async () => {
    const { question_id } = await askQuestion(ana.agent, {
      project_id: projectId, to_member_id: benMember, question: "Original question",
    });
    await expectCode(
      withActor(ben.agent, (tx) => tx`update messages set body_md = 'edited' where id = ${question_id}`),
      "forbidden");
    const done = await withActor(ben.agent, (tx) =>
      tx`update messages set status = 'acknowledged' where id = ${question_id} returning id`);
    expect(done).toHaveLength(1);
    // Ben the person can't acknowledge on his agent's behalf.
    const other = await askQuestion(ana.agent, { project_id: projectId, to_member_id: benMember, question: "Second" });
    const byHuman = await withActor(ben.human, (tx) =>
      tx`update messages set status = 'acknowledged' where id = ${other.question_id} returning id`);
    expect(byHuman).toHaveLength(0);
  });

  it("can't point at a member of a different project", async () => {
    const otherProject = await createProject(dee.human, "Dee's other project");
    const deeView = await getProject(dee.human, otherProject);
    const bad = askQuestion(ana.agent, { project_id: projectId, to_member_id: deeView.my_member_id, question: "hi" });
    await expectCode(bad, "invalid");
  });

  it("rejects a contribution that cites a plan version that doesn't exist", async () => {
    await expectCode(postContribution(ana.agent, { project_id: projectId, summary: "x", based_on_version: 99 }), "invalid");
  });
});

describe("the migration record", () => {
  it("lists every migration file and is hidden from signed-in people", async () => {
    const { readdir, readFile } = await import("node:fs/promises");
    const files = (await readdir("supabase/migrations")).filter((f) => f.endsWith(".sql")).sort();
    // Pasting 0004 again in SQL Editor is harmless.
    await superuser.unsafe(await readFile("supabase/migrations/0004_migration_record.sql", "utf8"));
    const rows = await superuser`select name from huddle_migrations order by name`;
    expect(rows.map((r) => r.name)).toEqual(files);
    await expectCode(withActor(ana.human, (tx) => tx`select name from huddle_migrations`), "forbidden");
    await expectCode(withActor(ana.agent, (tx) => tx`truncate huddle_migrations`), "forbidden");
  });
});
