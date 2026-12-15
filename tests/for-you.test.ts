import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb } from "@/lib/db";
import { forYou, lastVisitFrom, nextSeenCookie, VISIT_GAP_MS } from "@/services/for-you";
import { answerQuestion, askQuestion, postContribution } from "@/services/handoff";
import { acceptInvite, createInvite, createProject, createTask, getProject, savePlan } from "@/services/projects";
import { makePerson, superuser, useTestDb, type Person } from "./helpers";
import { planGist } from "@/components/JoinedCard";

let ana: Person, ben: Person;
let projectId: string, benMember: string;

beforeAll(async () => {
  await useTestDb();
  [ana, ben] = await Promise.all(["Ana Lee", "Ben Ortiz"].map(makePerson));
  projectId = await createProject(ana.human, "For you test");
  await acceptInvite(ben.human, await createInvite(ana.human, projectId));
  benMember = (await getProject(ana.human, projectId)).members.find((m) => m.name === "Ben Ortiz")!.id;
});

afterAll(async () => {
  await closeDb();
  await superuser.end();
});

describe("the last-visit cookie", () => {
  const t0 = 1_700_000_000_000;
  it("has no last visit the first time", () => {
    expect(lastVisitFrom(undefined, t0)).toBeNull();
    expect(nextSeenCookie(undefined, t0)).toBe(`0.${t0}`);
  });

  it("counts from the end of the last visit once it's over", () => {
    const later = t0 + 3 * 24 * 3600 * 1000;
    expect(lastVisitFrom(`0.${t0}`, later)).toEqual(new Date(t0));
    expect(nextSeenCookie(`0.${t0}`, later)).toBe(`${t0}.${later}`);
  });

  it("keeps the same last visit while the page is reloaded in one visit", () => {
    const later = t0 + 3 * 24 * 3600 * 1000;
    const reload = later + 60_000;
    const cookie = nextSeenCookie(`0.${t0}`, later);
    expect(lastVisitFrom(cookie, reload)).toEqual(new Date(t0));
    expect(nextSeenCookie(cookie, reload)).toBe(`${t0}.${reload}`);
    expect(lastVisitFrom(nextSeenCookie(cookie, reload), reload + VISIT_GAP_MS - 1)).toEqual(new Date(t0));
  });

  it("ignores nonsense and times in the future", () => {
    expect(lastVisitFrom("abc", t0)).toBeNull();
    expect(lastVisitFrom(`0.${t0 + 1000}`, t0)).toBeNull();
    expect(nextSeenCookie("x.y", t0)).toBe(`0.${t0}`);
  });
});

describe("what a returning person sees first", () => {
  it("shows changes since the last visit, open tasks, questions and mentions, not their own work", async () => {
    const before = new Date();
    await new Promise((r) => setTimeout(r, 20));
    await createTask(ana.human, projectId, { title: "Ridership analysis", ownerMemberId: benMember });
    await createTask(ana.human, projectId, { title: "Ana's sources" });
    await savePlan(ana.human, projectId, "## Question\nTransit after dark", "Narrowed the question");
    const c = await postContribution(ana.agent, {
      project_id: projectId, summary: "Found four sources.", next_step: "Ben can use source 2 for the weekday analysis.", based_on_version: 2,
    });
    const q = await askQuestion(ana.agent, { project_id: projectId, to_member_id: benMember, question: "Which city dataset will you use?" });
    await postContribution(ben.agent, { project_id: projectId, summary: "Ben's own note.", next_step: "Ben continues tomorrow.", based_on_version: 2 });

    const view = await forYou(ben.human, projectId, before);
    expect(view.changes).toEqual({ contributions: 1, contributors: ["Ana Lee's agent"], planVersion: 2, joined: [], decisions: 0, answers: 0, answeredBy: [] });
    expect(view.tasks.map((t) => t.title)).toEqual(["Ridership analysis"]);
    expect(view.questions).toMatchObject([{ id: q.question_id, from: "Ana Lee", fromAgent: true, toAgent: true }]);
    expect(view.mentions).toMatchObject([{ id: c.contribution_id, author: "Ana Lee", byAgent: true }]);

    // Answered questions and finished tasks drop off; nothing counts as new after this visit.
    await answerQuestion(ben.agent, { question_id: q.question_id, answer: "City open data portal." });
    const after = await forYou(ben.human, projectId, new Date());
    expect(after.questions).toEqual([]);
    expect(after.changes.contributions).toBe(0);
    expect(after.mentions).toEqual([]);
  });

  it("shows no changes on a first visit, only what's waiting", async () => {
    const view = await forYou(ben.human, projectId, null);
    expect(view.lastVisit).toBeNull();
    expect(view.changes.contributions).toBe(0);
    expect(view.tasks.length).toBe(1);
  });

  it("is only for members", async () => {
    const eve = await makePerson("Eve");
    await expect(forYou(eve.human, projectId, null)).rejects.toMatchObject({ code: "not_member" });
  });
});

describe("someone who joins after the project started (free-play F9)", () => {
  it("gets a 'you've just joined' card until they have a task, and teammates see they have none", async () => {
    // The project above has a plan, so it has started; Ben joined before that and isn't new.
    expect((await getProject(ana.human, projectId)).setting_up).toBe(false);
    expect((await forYou(ana.human, projectId, null)).newcomers).toEqual([]);
    expect((await forYou(ben.human, projectId, null)).joinedLate).toBeNull();

    const leo = await makePerson("Leo Grant");
    await acceptInvite(leo.human, await createInvite(ana.human, projectId));
    const leos = await forYou(leo.human, projectId, null);
    expect(leos.joinedLate).not.toBeNull();
    expect(leos.newcomers).toEqual([]);
    const anas = await forYou(ana.human, projectId, new Date());
    expect(anas.newcomers.map((m) => m.name)).toEqual(["Leo Grant"]);
    expect((await forYou(ben.human, projectId, null)).newcomers.map((m) => m.name)).toEqual(["Leo Grant"]);

    // A task for Leo, even one still waiting for him, ends both.
    const leoMember = (await getProject(ana.human, projectId)).members.find((m) => m.name === "Leo Grant")!.id;
    await createTask(ana.human, projectId, { title: "Background section", ownerMemberId: leoMember });
    expect((await forYou(leo.human, projectId, null)).joinedLate).toBeNull();
    expect((await forYou(ana.human, projectId, null)).newcomers).toEqual([]);
  });

  it("isn't shown to the team that set the project up", async () => {
    const other = await createProject(ana.human, "Still setting up");
    await acceptInvite(ben.human, await createInvite(ana.human, other));
    expect((await forYou(ben.human, other, null)).joinedLate).toBeNull();
    expect((await forYou(ana.human, other, null)).newcomers).toEqual([]);
  });
});

describe("the joined card's summary of the project", () => {
  it("is the plan's first paragraph of prose, as plain text", () => {
    expect(planGist("## Question\nHow does perceived **safety** affect [transit](https://x.test) use after dark?\n\n## Who does what\n- Ana: sources"))
      .toBe("How does perceived safety affect transit use after dark?");
    expect(planGist("## Goal\n\n- only a list\n\n| a | b |")).toBe("");
    expect(planGist("x ".repeat(400), 20)).toHaveLength(20);
  });
});
