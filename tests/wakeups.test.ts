// Wake-ups (M2-2, migration 0014): adding course requirements or pressing
// "Ask my agent now" records a request and starts the person's Claude scheduled
// task; an agent's plan or suggested tasks answers it; agents without
// wake-ups hear about it in their briefing and whats_new.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => {
  class Redirect extends Error {
    constructor(public url: string) { super(`redirect ${url}`); }
  }
  return { Redirect };
});
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new nav.Redirect(url); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { closeDb, withActor } from "@/lib/db";
import { addContextAction, askAgentToPlanAction, saveWakeupAction, stopWakeupAction } from "@/app/actions";
import { setProjectAgentLimit } from "@/services/agents";
import { briefing } from "@/services/briefing";
import { whatsNew } from "@/services/handoff";
import { acceptInvite, createInvite, createProject, getProject } from "@/services/projects";
import { draftPlan, suggestTasks } from "@/services/setup";
import { getMyWakeup, requestAgentWake, saveWakeup, setWakeFetchForTests, stopWakeup } from "@/services/wakeups";
import { makePerson, superuser, useTestDb, type Person } from "./helpers";

const URL_A = "https://api.anthropic.com/v1/claude_code/routines/trig_01AnaTask/fire";
const TOKEN_A = "sk-ant-oat01-" + "a".repeat(40);
const SESSION = "https://claude.ai/code/session_01Run";

let ana: Person, ben: Person;
let projectId: string;
let calls: { url: string; init: RequestInit }[] = [];
let reply: () => Response;

function form(fields: Record<string, string>) {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

async function asPerson(p: Person, run: () => Promise<unknown>): Promise<string> {
  process.env.HUDDLE_DEV_USER_ID = p.human.userId;
  try {
    await run();
  } catch (e) {
    if (e instanceof nav.Redirect) return e.url;
    throw e;
  }
  throw new Error("expected a redirect");
}

const upload = (p: Person, text = "Final report: 3,000 words, due Dec 5. AI may be used for research only.") =>
  asPerson(p, () => addContextAction(form({ project_id: projectId, content: text, title: "Brief" })));

/** Lets the next request start right away instead of joining the one from a moment ago. */
const age = () => superuser`update wake_requests set created_at = created_at - interval '5 minutes'`;

beforeAll(async () => {
  await useTestDb();
  [ana, ben] = await Promise.all(["Ana", "Ben"].map(makePerson));
  projectId = await createProject(ana.human, "Transit after dark");
  await acceptInvite(ben.human, await createInvite(ana.human, projectId));
  setWakeFetchForTests(async (url, init) => {
    calls.push({ url: String(url), init: init ?? {} });
    return reply();
  });
});

beforeEach(async () => {
  calls = [];
  reply = () => Response.json({ type: "routine_fire", claude_code_session_id: "session_01Run", claude_code_session_url: SESSION });
  await superuser`update wake_requests set done_at = now() where done_at is null`;
  await age();
});

afterAll(async () => {
  setWakeFetchForTests(null);
  await closeDb();
  await superuser.end();
});

describe("setting up wake-ups", () => {
  it("keeps the token in Vault, never in Huddle's own table or the page", async () => {
    expect(await asPerson(ana, () => saveWakeupAction(form({ fire_url: URL_A, token: TOKEN_A, wake_on_upload: "on" }))))
      .toBe("/connect?wakeup=saved#wake-ups");
    const [row] = await superuser`select * from run_triggers where user_id = ${ana.human.userId}`;
    expect(JSON.stringify(row)).not.toContain(TOKEN_A);
    const [secret] = await superuser`select secret from vault.secrets where id = ${row.token_secret_id}`;
    expect(secret.secret).toBe(TOKEN_A);
    const mine = await getMyWakeup(ana.human);
    expect(mine).toMatchObject({ fire_url: URL_A, wake_on_upload: true });
    expect(JSON.stringify(mine)).not.toContain(TOKEN_A);
  });

  it("refuses addresses other than Claude's fire URL, bad tokens, and agents", async () => {
    const url = await asPerson(ana, () => saveWakeupAction(form({ fire_url: "https://evil.example/fire", token: TOKEN_A })));
    expect(decodeURIComponent(url)).toContain("Paste the Fire URL");
    await expect(saveWakeup(ana.human, { url: URL_A, token: "hk_not-a-claude-token", onUpload: true })).rejects.toThrow(/sk-ant-oat01-/);
    await expect(saveWakeup(ana.agent, { url: URL_A, token: TOKEN_A, onUpload: true })).rejects.toThrow(/signed in on the page/);
    // Even straight to the database, an agent can't save one or read the token back.
    await expect(withActor(ana.agent, (tx) => tx`select save_agent_wakeup(${URL_A}, ${TOKEN_A}, true)`)).rejects.toThrow();
    await expect(withActor(ana.agent, (tx) => tx`select * from my_agent_wakeup()`)).rejects.toThrow();
    await expect(withActor(ana.human, (tx) => tx`update run_triggers set fire_url = 'https://api.anthropic.com/x'`)).rejects.toThrow();
    await expect(withActor(ana.human, (tx) => tx`insert into wake_requests (project_id, requested_by, reason)
      select ${projectId}, id, 'asked' from project_members where user_id = ${ana.human.userId}`)).rejects.toThrow();
  });

  it("gives each person only their own token", async () => {
    const [benSees] = await withActor(ben.human, (tx) => tx`select * from my_agent_wakeup()`);
    expect(benSees).toBeUndefined();
    const [anaSees] = await withActor(ana.human, (tx) => tx`select * from my_agent_wakeup()`);
    expect(anaSees.token).toBe(TOKEN_A);
    expect(await withActor(ben.human, (tx) => tx`select * from run_triggers`)).toHaveLength(0);
  });
});

describe("adding requirements wakes the uploader's agent", () => {
  it("confirms the saved brief and explains a denied request from an outdated form", async () => {
    const id = await createProject(ana.human, "Settings changed");
    await setProjectAgentLimit(ana.human, id, "paused");
    const fields = { project_id: id, content: "Compare normal weekdays.", title: "Brief", planning: "ask" };
    const url = await asPerson(ana, () => addContextAction(form(fields)));
    const error = new URL(url, "https://huddle.test").searchParams.get("error");
    expect(error).toMatch(/Brief saved.*No agent was asked.*Active/);
    const view = await getProject(ana.human, id);
    expect(view.context).toHaveLength(1);
    expect(view.wake_request).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("saves requirements without asking agents when the uploader chooses save only", async () => {
    await saveWakeup(ana.human, { url: URL_A, token: TOKEN_A, onUpload: true });
    const id = await createProject(ana.human, "Save only");
    const fields = { project_id: id, content: "Compare weekday service.", title: "Brief", planning: "skip" };
    expect(await asPerson(ana, () => addContextAction(form(fields)))).toBe(`/p/${id}#context`);
    const view = await getProject(ana.human, id);
    expect(view.context).toMatchObject([{ title: "Brief" }]);
    expect(view.wake_request).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("starts the scheduled task with the project id only, and shows the run on the page", async () => {
    expect(await upload(ana)).toBe(`/p/${projectId}#context`);
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0];
    expect(url).toBe(URL_A);
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN_A}`);
    const body = JSON.parse(String(init.body));
    expect(body.text).toContain(projectId);
    expect(body.text).not.toContain("3,000 words");

    const view = await getProject(ben.human, projectId);
    expect(view.wake_request).toMatchObject({ fire_status: "started", session_url: SESSION, requested_by_name: "Ana", done_at: null });
    expect(view.wake_request!.requested_by_me).toBe(false);
  });

  it("starts it once for several files added together", async () => {
    await upload(ana);
    await upload(ana, "Rubric: clarity 40%, evidence 60%.");
    await upload(ben, "Ben's notes from the first meeting.");
    expect(calls).toHaveLength(1);
  });

  it("is answered when an agent suggests tasks", async () => {
    await upload(ana);
    const request = (await whatsNew(ana.agent, projectId)).team_asked_for_a_plan!;
    await suggestTasks(ana.agent, { project_id: projectId, planning_ref: request.planning_ref, tasks: [{ title: "Clean the ridership data" }] });
    const view = await getProject(ana.human, projectId);
    expect(view.wake_request).toMatchObject({ done_by_name: "Ana" });
    expect(view.wake_request!.done_at).not.toBeNull();
    // A new upload after that asks again.
    await age();
    await upload(ana);
    expect(calls).toHaveLength(2);
  });

  it("keeps a new planning request open through unrelated edits and rejects a response to an older brief", async () => {
    await upload(ana, "Make a weekday chart");
    const pending = async () => (await whatsNew(ben.agent, projectId)).team_asked_for_a_plan;
    const first = (await pending())!;
    await suggestTasks(ben.agent, { project_id: projectId, tasks: [{ title: "Proofread the appendix" }] });
    expect(await pending()).toBeDefined();

    // One combined ask while the owner is uploading several items. The brief still changed.
    const { marker } = await briefing(ana.agent);
    await upload(ana, "Correction: exclude Friday's game.");
    for (const agent of [ana.agent, ben.agent]) {
      const news = (await briefing(agent, marker)).text;
      expect(news).toContain("course context changed");
      expect(news).not.toContain("Friday");
    }
    expect(calls).toHaveLength(1);
    const respond = (planning_ref: string) => draftPlan(ben.agent, {
      project_id: projectId, planning_ref, body_md: "Compare normal weekdays.",
    });
    await expect(respond(first.planning_ref)).rejects.toMatchObject({ code: "conflict" });
    const revised = (await pending())!;
    expect(revised.planning_ref).not.toBe(first.planning_ref);
    expect((await getProject(ana.human, projectId)).plan_drafts).toHaveLength(0);
    await respond(revised.planning_ref);
    expect(await pending()).toBeUndefined();
    expect((await getProject(ana.human, projectId)).wake_request?.done_by_name).toBe("Ben");
    await expect(suggestTasks(ana.agent, {
      project_id: projectId, planning_ref: revised.planning_ref, tasks: [{ title: "Duplicate answer" }],
    })).rejects.toMatchObject({ code: "conflict" });
  });

  it("records why it couldn't start, and the upload still works", async () => {
    reply = () => new Response("{}", { status: 401 });
    expect(await upload(ana)).toBe(`/p/${projectId}#context`);
    const view = await getProject(ana.human, projectId);
    expect(view.wake_request).toMatchObject({ fire_status: "failed", requested_by_me: true });
    expect(view.wake_request!.error).toMatch(/didn't accept the token/);
    expect((await getMyWakeup(ana.human))!.last_error).toMatch(/didn't accept the token/);
  });

  it("waits for the button when the person turned off starting on upload", async () => {
    await saveWakeup(ana.human, { url: URL_A, token: "", onUpload: false });
    await upload(ana);
    expect(calls).toHaveLength(0);
    expect((await getProject(ana.human, projectId)).wake_request).toMatchObject({ fire_status: "off" });
    await age();
    expect(await asPerson(ana, () => askAgentToPlanAction(form({ project_id: projectId })))).toBe(`/p/${projectId}#agent-plan`);
    expect(calls).toHaveLength(1);
    await saveWakeup(ana.human, { url: URL_A, token: "", onUpload: true });
  });
});

describe("agents without wake-ups", () => {
  it("hear about the request in their briefing and whats_new until an agent answers it", async () => {
    expect(await requestAgentWake(ben.human, projectId, "asked")).toEqual({ status: "not_set_up" });
    expect(calls).toHaveLength(0);

    for (const p of [ana, ben]) {
      expect((await briefing(p.agent)).text).toContain("the team asked agents to plan from the course requirements");
    }
    const news = await whatsNew(ben.agent, projectId);
    expect(news.team_asked_for_a_plan).toMatchObject({ asked_by: ["Ben"] });
    // People reading the page don't get the agent's instructions.
    expect((await whatsNew(ben.human, projectId)).team_asked_for_a_plan).toBeUndefined();

    await suggestTasks(ben.agent, { project_id: projectId, planning_ref: news.team_asked_for_a_plan!.planning_ref, tasks: [{ title: "Draft the survey" }] });
    expect((await briefing(ana.agent)).text).not.toContain("asked agents to plan");
    expect((await whatsNew(ben.agent, projectId)).team_asked_for_a_plan).toBeUndefined();
  });

  it("their person's own request shows in a briefing that only covers news since a marker", async () => {
    const { marker } = await briefing(ben.agent);
    await requestAgentWake(ben.human, projectId, "asked");
    expect((await briefing(ben.agent, marker)).text).toContain("asked agents to plan");
  });
});

describe("stopping", () => {
  it("deletes the token from Vault at once, and nothing starts after that", async () => {
    const [{ token_secret_id }] = await superuser`select token_secret_id from run_triggers where user_id = ${ana.human.userId}`;
    expect(await asPerson(ana, () => stopWakeupAction())).toBe("/connect?wakeup=stopped#wake-ups");
    expect(await superuser`select 1 from vault.secrets where id = ${token_secret_id}`).toHaveLength(0);
    expect(await getMyWakeup(ana.human)).toBeNull();
    await upload(ana);
    expect(calls).toHaveLength(0);
    expect((await getProject(ana.human, projectId)).wake_request).toMatchObject({ fire_status: "not_set_up" });
    await stopWakeup(ana.human); // stopping twice is fine
  });
});
