// F10: agents change the plan directly and move their own person's tasks, through the connector.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { closeDb } from "@/lib/db";
import { setAgentKeysForTests } from "@/lib/agent-auth";
import { handleMcp } from "@/mcp/handler";
import { saveAgentProfile } from "@/services/agents";
import { acceptInvite, createInvite, createProject, createTask, getProject, planHistory, savePlan, setOwnTaskState } from "@/services/projects";
import { agentTaskStates } from "@/services/schemas";
import { suggestTasks } from "@/services/setup";
import { makePerson, superuser, useTestDb, type Person } from "./helpers";

const ISSUER = "https://auth.huddle.test/auth/v1";
let sign: (claims: Record<string, unknown>) => Promise<string>;
let ana: Person, ben: Person, eve: Person;
let projectId: string, anaMember: string, benMember: string;

async function call(p: Person, name: string, args: Record<string, unknown>) {
  const token = await sign({ sub: p.agent.userId, client_id: p.agent.clientId, role: "authenticated" });
  const res = await handleMcp(new Request("https://huddle.test/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json", accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18", authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }));
  const result = (await res.json()).result;
  const text = result.content[0].text as string;
  let value: unknown = text;
  try { value = JSON.parse(text); } catch { /* validation errors are plain text */ }
  return { isError: !!result.isError, value: value as Record<string, unknown> };
}

beforeAll(async () => {
  await useTestDb();
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  setAgentKeysForTests(createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" }] }), ISSUER);
  sign = (claims) => new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(ISSUER).setIssuedAt().setExpirationTime("10m").sign(privateKey);
  [ana, ben, eve] = await Promise.all(["Ana", "Ben", "Eve"].map(makePerson));
  projectId = await createProject(ana.human, "Agents act");
  await acceptInvite(ben.human, await createInvite(ana.human, projectId));
  const view = await getProject(ana.human, projectId);
  anaMember = view.my_member_id;
  benMember = view.members.find((m) => m.name === "Ben")!.id;
});

afterAll(async () => {
  await closeDb();
  await superuser.end();
});

describe("agents change the plan", () => {
  it("saves a new current version right away, labelled as the agent's, and starts the project", async () => {
    const before = await getProject(ana.human, projectId);
    expect(before.setting_up).toBe(true);
    const r = await call(ben, "update_plan", {
      project_id: projectId, based_on_version: before.plan.version, body_md: "## Goal\nWeekday riders", change_summary: "First plan from the brief",
    });
    expect(r.isError).toBe(false);
    expect(r.value).toMatchObject({ version: before.plan.version + 1 });

    const after = await getProject(ana.human, projectId);
    expect(after.plan).toMatchObject({ body_md: "## Goal\nWeekday riders", change_summary: "First plan from the brief" });
    expect(after.setting_up).toBe(false);
    expect((await planHistory(ana.human, projectId))[0]).toMatchObject({ status: "approved", author: "Ben", authored_via: "agent" });
  });

  it("refuses a change based on an older version, saying what to do", async () => {
    const { plan } = await getProject(ana.human, projectId);
    await savePlan(ana.human, projectId, "## Goal\nWeekend riders", "Weekends");
    const r = await call(ben, "update_plan", { project_id: projectId, based_on_version: plan.version, body_md: "x", change_summary: "late" });
    expect(r).toMatchObject({ isError: true, value: { error: "conflict" } });
    expect(String(r.value.message)).toContain("read it again");
  });

  it("refuses read-only agents, outsiders and an empty plan", async () => {
    const { plan } = await getProject(ana.human, projectId);
    const change = { project_id: projectId, based_on_version: plan.version, body_md: "## New", change_summary: "c" };
    await saveAgentProfile(ben.human, { name: "Ben's agent", about: "", mode: "read_only" });
    expect((await call(ben, "update_plan", change)).value).toMatchObject({ error: "forbidden" });
    await saveAgentProfile(ben.human, { name: "Ben's agent", about: "", mode: "active" });
    expect((await call(eve, "update_plan", change)).value).toMatchObject({ error: "not_member" });
    expect((await call(ben, "update_plan", { ...change, body_md: "   " })).value).toMatchObject({ error: "invalid" });
  });
});

describe("agents move their own person's tasks", () => {
  it("accepts a suggestion for its person, which then counts as reviewed", async () => {
    const { task_ids: [mine, anas] } = await suggestTasks(ana.agent, { project_id: projectId, tasks: [
      { title: "Ridership analysis", owner_member_id: benMember }, { title: "Sources", owner_member_id: anaMember },
    ] });
    const r = await call(ben, "set_task_state", { task_id: mine, state: "accepted" });
    expect(r).toMatchObject({ isError: false, value: { from: "proposed", to: "accepted" } });
    const tasks = (await getProject(ana.human, projectId)).tasks;
    expect(tasks.find((t) => t.id === mine)).toMatchObject({ state: "accepted", suggestion: false });

    // Not someone else's.
    expect((await call(ben, "set_task_state", { task_id: anas, state: "accepted" })).value).toMatchObject({ error: "forbidden" });
    expect(tasks.find((t) => t.id === anas)).toMatchObject({ state: "proposed", suggestion: true });
  });

  it("moves its person's task along, records it, and can't send it back to proposed", async () => {
    const id = await createTask(ana.human, projectId, { title: "Charts", description: "", ownerMemberId: benMember });
    expect((await call(ben, "set_task_state", { task_id: id, state: "in_progress" })).isError).toBe(false);
    expect((await call(ben, "set_task_state", { task_id: id, state: "done" })).value).toMatchObject({ from: "in_progress", to: "done" });
    expect((await call(ben, "set_task_state", { task_id: id, state: "proposed" })).isError).toBe(true);
    const [event] = await superuser`select actor_via, data from events where subject_id = ${id} and type = 'task_state' order by id desc limit 1`;
    expect(event).toMatchObject({ actor_via: "agent", data: { from: "in_progress", to: "done" } });
    // Every state the tool offers works (a simulated run found "waiting" always failed: it needs who it waits on).
    for (const state of agentTaskStates) {
      expect((await call(ben, "set_task_state", { task_id: id, state })).isError, state).toBe(false);
    }
    expect((await call(ben, "set_task_state", { task_id: id, state: "waiting" })).isError).toBe(true);
  });

  it("is refused for outsiders, read-only agents, and people (who use the page)", async () => {
    const id = await createTask(ana.human, projectId, { title: "Slides", description: "", ownerMemberId: benMember });
    expect((await call(eve, "set_task_state", { task_id: id, state: "done" })).value).toMatchObject({ error: "not_found" });
    await saveAgentProfile(ben.human, { name: "Ben's agent", about: "", mode: "read_only" });
    expect((await call(ben, "set_task_state", { task_id: id, state: "done" })).value).toMatchObject({ error: "forbidden" });
    await saveAgentProfile(ben.human, { name: "Ben's agent", about: "", mode: "active" });
    await expect(setOwnTaskState(ben.human, id, "done")).rejects.toMatchObject({ code: "forbidden" });
  });
});
