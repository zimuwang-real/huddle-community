// Sign-in uses HUDDLE_DEV_USER_ID. Most actions redirect; inline plan saves return their result.
import { taskStates } from "@/services/schemas";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const nav = vi.hoisted(() => {
  class Redirect extends Error {
    constructor(public url: string) { super(`redirect ${url}`); }
  }
  const signInWithOAuth = vi.fn();
  return { Redirect, revalidated: [] as string[], revokeError: null as null | { message: string }, signInWithOAuth };
});

vi.mock("next/navigation", () => ({
  redirect: (url: string) => { throw new nav.Redirect(url); },
  notFound: () => { throw new nav.Redirect("/404"); },
}));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => { nav.revalidated.push(p); } }));
vi.mock("@/lib/supabase/server", () => ({
  supabaseServer: async () => ({
    auth: {
      getClaims: async () => ({ data: null }),
      signInWithOAuth: nav.signInWithOAuth,
      oauth: { revokeGrant: async () => ({ data: nav.revokeError ? null : {}, error: nav.revokeError }) },
    },
  }),
}));

import { closeDb } from "@/lib/db";
import {
  createInviteAction, createProjectAction, createTaskAction, disconnectAgentAction, savePlanAction, setTaskStateAction,
} from "@/app/actions";
import JoinPage from "@/app/join/[token]/page";
import { joinProjectAction, switchAccountAction } from "@/app/join/[token]/actions";
import { getProject } from "@/services/projects";
import { touchConnection } from "@/services/handoff";
import { makePerson, superuser, useTestDb, type Person } from "./helpers";

let ana: Person, ben: Person, eve: Person;
let projectId: string;

function form(fields: Record<string, string>) {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

/** Runs an action as `p` and returns where it redirected. */
async function as(p: Person | null, run: () => Promise<unknown>): Promise<string> {
  if (p) process.env.HUDDLE_DEV_USER_ID = p.human.userId;
  else delete process.env.HUDDLE_DEV_USER_ID;
  try {
    await run();
  } catch (e) {
    if (e instanceof nav.Redirect) return e.url;
    throw e;
  }
  throw new Error("expected a redirect");
}

const errorOf = (url: string) => new URL(url, "https://huddle.test").searchParams.get("error");

beforeAll(async () => {
  await useTestDb();
  [ana, ben, eve] = await Promise.all(["Ana", "Ben", "Eve"].map(makePerson));
});

beforeEach(() => {
  nav.revalidated.length = 0;
  nav.revokeError = null;
});

afterAll(async () => {
  delete process.env.HUDDLE_DEV_USER_ID;
  await closeDb();
  await superuser.end();
});

describe("creating a project", () => {
  it("opens the new project", async () => {
    const url = await as(ana, () => createProjectAction(form({ title: "  Transit study  " })));
    expect(url).toMatch(/^\/p\/[0-9a-f-]{36}$/);
    expect(nav.revalidated).toEqual(["/"]);
    projectId = url.slice(3);
    expect((await getProject(ana.human, projectId)).project.title).toBe("Transit study");
  });

  it("explains a missing title", async () => {
    const url = await as(ana, () => createProjectAction(form({ title: "   " })));
    expect(url.startsWith("/?error=")).toBe(true);
    expect(errorOf(url)).toContain("Give the project a title");
  });

  it("sends a signed-out person to sign in", async () => {
    expect(await as(null, () => createProjectAction(form({ title: "x" })))).toBe("/login?next=%2F");
  });
});

describe("invites and joining", () => {
  it("waits for the person shown on the invitation to confirm before joining", async () => {
    const url = await as(ana, () => createInviteAction(form({ project_id: projectId })));
    const token = new URL(url, "https://huddle.test").searchParams.get("invite")!;
    expect(url).toContain("#team");
    process.env.HUDDLE_DEV_USER_ID = ben.human.userId;
    const page = await JoinPage({ params: Promise.resolve({ token }), searchParams: Promise.resolve({}) });
    const html = renderToStaticMarkup(page);
    expect(html).toContain("dev@localhost");
    expect(html).toContain("Join project");
    expect(html).not.toContain("Transit study");
    expect((await getProject(ana.human, projectId)).members.map((m) => m.name)).toEqual(["Ana"]);

    // A different account in the same browser needs to confirm again.
    expect(await as(eve, () => joinProjectAction(token, ben.human.userId))).toBe(`/join/${token}`);
    expect(await as(null, () => joinProjectAction(token, ben.human.userId))).toBe(`/login?next=%2Fjoin%2F${token}`);
    expect((await getProject(ana.human, projectId)).members.map((m) => m.name)).toEqual(["Ana"]);

    expect(await as(ben, () => joinProjectAction(token, ben.human.userId))).toBe(`/p/${projectId}`);
    expect((await getProject(ana.human, projectId)).members.map((m) => m.name)).toEqual(["Ana", "Ben"]);
  });

  it("asks Google to choose an account and returns only to the invitation", async () => {
    nav.signInWithOAuth.mockResolvedValueOnce({ data: { url: "https://accounts.example.com/" }, error: null });
    const token = "invite?next=//example.com";
    expect(await as(ben, () => switchAccountAction(token))).toBe("https://accounts.example.com/");
    const callback = new URL(nav.signInWithOAuth.mock.calls[0][0].options.redirectTo);
    expect(callback.origin + callback.pathname).toBe("https://huddle.test/auth/callback");
    expect([...callback.searchParams]).toEqual([["next", "/join/invite%3Fnext%3D%2F%2Fexample.com"]]);
    expect(nav.signInWithOAuth).toHaveBeenCalledWith({
      provider: "google",
      options: { redirectTo: callback.href, queryParams: { prompt: "select_account" } },
    });

    nav.signInWithOAuth.mockResolvedValueOnce({ data: { url: null }, error: new Error("OAuth unavailable") });
    expect(await as(ben, () => switchAccountAction("another-invite"))).toBe("/join/another-invite?switchFailed=1");
  });

  it("explains a bad invite link", async () => {
    process.env.HUDDLE_DEV_USER_ID = eve.human.userId;
    expect(await joinProjectAction("not-a-real-token", eve.human.userId)).toContain("invalid or expired");
  });

  it("doesn't let an outsider make invites", async () => {
    const url = await as(eve, () => createInviteAction(form({ project_id: projectId })));
    expect(errorOf(url)).toBe("You are not a member of this project.");
  });
});

describe("the plan", () => {
  function save(person: Person, fields: Record<string, string>) {
    process.env.HUDDLE_DEV_USER_ID = person.human.userId;
    return savePlanAction(form({ project_id: projectId, ...fields }));
  }

  it("saves a new version and refreshes the project in place", async () => {
    const result = await save(ben, { based_on: "1", body: "## Goal\nWeekdays", summary: "Weekdays only" });
    expect(result).toEqual({ version: 2 });
    expect(nav.revalidated).toEqual([`/p/${projectId}`]);
    expect((await getProject(ana.human, projectId)).plan).toMatchObject({ version: 2, change_summary: "Weekdays only" });
  });

  it("returns errors without navigating away from the unsaved text", async () => {
    expect(await save(ana, { based_on: "2", body: "x".repeat(50001) })).toMatchObject({ error: expect.stringContaining("too long") });
    expect(await save(eve, { based_on: "2", body: "mine" })).toMatchObject({ error: expect.stringContaining("only a member") });
    expect(await save(ana, { based_on: "1", body: "old" })).toMatchObject({ error: expect.stringContaining("Someone saved") });
    expect(await save(ana, { body: "no version" })).toMatchObject({ error: expect.stringContaining("version") });
    expect(nav.revalidated).toEqual([]);
    expect((await getProject(ana.human, projectId)).plan.version).toBe(2);
  });

  it("accepts a quick edit without a summary", async () => {
    expect(await save(ana, { based_on: "2", body: "## Goal\nWeekday mornings" })).toEqual({ version: 3 });
    expect((await getProject(ana.human, projectId)).plan.change_summary).toBe("Updated plan");
  });
});

describe("tasks", () => {
  let taskId: string;

  it("adds a task with an owner, who accepts it themselves (migration 0015)", async () => {
    const benMember = (await getProject(ana.human, projectId)).members.find((m) => m.name === "Ben")!.id;
    const url = await as(ana, () => createTaskAction(form({ project_id: projectId, title: "Collect sources", owner: benMember })));
    expect(url).toBe(`/p/${projectId}#tasks`);
    const task = (await getProject(ana.human, projectId)).tasks[0];
    expect(task).toMatchObject({ title: "Collect sources", owner_name: "Ben", state: "proposed" });
    taskId = task.id;
    // Only Ben moves it now; Ana's state menu is refused.
    expect(errorOf(await as(ana, () => setTaskStateAction(form({ project_id: projectId, task_id: taskId, state: "accepted" })))))
      .toContain("only Ben can change it");
  });

  it("explains a missing title and an owner from another project", async () => {
    expect(errorOf(await as(ana, () => createTaskAction(form({ project_id: projectId, title: "" }))))).toContain("Give the task a title");
    const other = await as(eve, () => createProjectAction(form({ title: "Eve's project" })));
    const eveMember = (await getProject(eve.human, other.slice(3))).my_member_id;
    const url = await as(ana, () => createTaskAction(form({ project_id: projectId, title: "Sneaky", owner: eveMember })));
    expect(errorOf(url)).toBe("It refers to something that isn't in this project.");
  });

  it("moves a task and refuses unknown states and tasks", async () => {
    expect(await as(ben, () => setTaskStateAction(form({ project_id: projectId, task_id: taskId, state: "in_progress" }))))
      .toBe(`/p/${projectId}#tasks`);
    expect((await getProject(ana.human, projectId)).tasks[0].state).toBe("in_progress");
    expect(errorOf(await as(ben, () => setTaskStateAction(form({ project_id: projectId, task_id: taskId, state: "finished" })))))
      .toBe("Unknown task state.");
    expect(errorOf(await as(ben, () => setTaskStateAction(form({
      project_id: projectId, task_id: "00000000-0000-0000-0000-000000000000", state: "done",
    }))))).toBe("Task not found.");
  });

  it("offers only states that work", async () => {
    // "waiting" needs who the task waits on, which the page doesn't ask; it isn't offered.
    for (const state of taskStates.filter((s) => s !== "proposed")) {
      expect(await as(ben, () => setTaskStateAction(form({ project_id: projectId, task_id: taskId, state }))), state).toBe(`/p/${projectId}#tasks`);
    }
  });
});

describe("disconnecting an AI app", () => {
  it("says so when Supabase can't revoke the app, and leaves it connected", async () => {
    await touchConnection({ ...ana.agent, issuedAt: Math.floor(Date.now() / 1000) });
    nav.revokeError = { message: "network" };
    const url = await as(ana, () => disconnectAgentAction(form({ client_id: ana.agent.clientId! })));
    expect(errorOf(url)).toBe("Couldn't disconnect that app. Please try again.");
    const seen = async () => (await getProject(ben.human, projectId)).members.find((m) => m.name === "Ana")!.agent_last_seen;
    expect(await seen()).not.toBeNull();

    nav.revokeError = null;
    expect(await as(ana, () => disconnectAgentAction(form({ client_id: ana.agent.clientId! }))))
      .toBe("/connect?disconnected=1#apps");
    expect(nav.revalidated).toEqual(["/connect"]);
    expect(await seen()).toBeNull();
  });
});
