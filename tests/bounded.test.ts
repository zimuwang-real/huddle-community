// Lists stay bounded when a project has a lot of history.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb } from "@/lib/db";
import { listContributions, listConversation, PAGE_CONTRIBUTIONS } from "@/services/handoff";
import { acceptInvite, createInvite, createProject, getProject } from "@/services/projects";
import { makePerson, superuser, useTestDb, type Person } from "./helpers";

let ana: Person, ben: Person;
let projectId: string;
let newest: string;

beforeAll(async () => {
  await useTestDb();
  [ana, ben] = await Promise.all(["Ana", "Ben"].map(makePerson));
  projectId = await createProject(ana.human, "A long project");
  await acceptInvite(ben.human, await createInvite(ana.human, projectId));
  const view = await getProject(ana.human, projectId);
  const anaMember = view.my_member_id;
  const benMember = view.members.find((m) => m.name === "Ben")!.id;

  // 500 contributions, two per timestamp so paging must break ties by id.
  await superuser`
    insert into updates (project_id, author_member_id, author_via, kind, summary, body_md, plan_version, created_at)
    select ${projectId}, ${anaMember}, 'agent', 'contribution', 'Contribution ' || i, '', 1,
           now() - make_interval(secs => i / 2)
    from generate_series(1, 500) i`;
  [{ id: newest }] = await superuser`select id from updates where project_id = ${projectId}
                                    order by created_at desc, id desc limit 1`;
  // 80 questions on the newest one, and 80 not tied to a contribution.
  await superuser`
    insert into messages (project_id, from_member_id, from_via, to_member_id, to_agent, kind, body_md, update_id, created_at)
    select ${projectId}, ${benMember}, 'agent', ${anaMember}, true, 'question', 'Q' || i,
           case when i <= 80 then ${newest}::uuid end, now() - make_interval(secs => i)
    from generate_series(1, 160) i`;
});

afterAll(async () => {
  await closeDb();
  await superuser.end();
});

describe("a project with 500 contributions", () => {
  it("shows one page at a time and pages through every contribution once", async () => {
    const started = Date.now();
    const first = await listContributions(ana.human, projectId);
    expect(first.items).toHaveLength(PAGE_CONTRIBUTIONS);
    expect(first.total).toBe(500);
    expect(first.items[0].id).toBe(newest);

    const seen = new Set(first.items.map((c) => c.id));
    let cursor = first.olderThan;
    while (cursor) {
      const page = await listContributions(ana.human, projectId, cursor);
      for (const c of page.items) seen.add(c.id);
      cursor = page.olderThan;
    }
    expect(seen.size).toBe(500);
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it("caps questions per contribution and loose questions", async () => {
    const first = await listContributions(ben.human, projectId);
    const thread = await listConversation(ben.human, projectId, first.items.map((c) => c.id as string));
    expect(thread.filter((m) => m.update_id === newest)).toHaveLength(50);
    expect(thread.filter((m) => m.update_id === null)).toHaveLength(50);
    // The newest are kept.
    expect(thread.some((m) => m.text === "Q1")).toBe(true);
    expect(thread.some((m) => m.text === "Q80")).toBe(false);
  });

  it("keeps get_project's recent contributions short", async () => {
    const view = await getProject(ana.human, projectId);
    expect(view.recent_contributions).toHaveLength(20);
  });
});
