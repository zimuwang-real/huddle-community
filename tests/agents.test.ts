// Agent profiles and modes: who can see and change them, and what each mode allows.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { closeDb, withActor } from "@/lib/db";
import { setAgentKeysForTests } from "@/lib/agent-auth";
import { handleMcp } from "@/mcp/handler";
import { setProjectAgentLimit, fitsPreference, getAgentProfile, reportAgentInfo, sameModel, saveAgentProfile, startCommands } from "@/services/agents";
import { askQuestion, postContribution, touchConnection } from "@/services/handoff";
import { acceptInvite, createInvite, createProject, createTask, getProject } from "@/services/projects";
import { requestAgentWake } from "@/services/wakeups";
import { makePerson, superuser, useTestDb, type Person } from "./helpers";

const ISSUER = "https://auth.huddle.test/auth/v1";
let sign: (claims: Record<string, unknown>) => Promise<string>;
let ana: Person, ben: Person, eve: Person;
let projectId: string, benMember: string;

const setMode = (p: Person, mode: string) => saveAgentProfile(p.human, { name: `${p.name}'s Claude`, about: "", mode });
const post = (p: Person, summary: string) => postContribution(p.agent, { project_id: projectId, summary, based_on_version: 1 });

/** Sends one MCP request as `p`'s agent and returns the JSON-RPC result. */
async function rpc(p: Person, method: string, params: Record<string, unknown>) {
  const token = await sign({ sub: p.human.userId, role: "authenticated", client_id: p.agent.clientId });
  const res = await handleMcp(new Request("https://huddle.test/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json", accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18", authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }));
  return (await res.json()).result;
}

/** Calls one connector tool as `p`'s agent and returns the parsed result. */
async function tool(p: Person, name: string, args: Record<string, unknown> = {}) {
  const result = await rpc(p, "tools/call", { name, arguments: args });
  return { isError: !!result.isError, value: JSON.parse(result.content[0].text) };
}

beforeAll(async () => {
  await useTestDb();
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" };
  setAgentKeysForTests(createLocalJWKSet({ keys: [jwk] }), ISSUER);
  sign = (claims) => new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(ISSUER).setIssuedAt().setExpirationTime("10m").sign(privateKey);

  [ana, ben, eve] = await Promise.all(["Ana", "Ben", "Eve"].map(makePerson));
  projectId = await createProject(ana.human, "Agent profiles");
  await acceptInvite(ben.human, await createInvite(ana.human, projectId));
  benMember = (await getProject(ana.human, projectId)).members.find((m) => m.name === "Ben")!.id;
});

afterAll(async () => {
  await closeDb();
  await superuser.end();
});

describe("agent profiles", () => {
  it("starts active with a default name, and teammates can see it", async () => {
    const mine = await getAgentProfile(ana.human, ana.human.userId);
    expect(mine).toMatchObject({ name: "Ana's agent", mode: "active", is_mine: true, apps: 0, last_seen_at: null });
    expect(await getAgentProfile(ben.human, ana.human.userId)).toMatchObject({ name: "Ana's agent", is_mine: false });
  });

  it("is hidden from people who share no project", async () => {
    await expect(getAgentProfile(eve.human, ana.human.userId)).rejects.toMatchObject({ code: "not_found" });
  });

  it("shows connection state and recent work", async () => {
    await touchConnection({ ...ana.agent, issuedAt: Math.floor(Date.now() / 1000) });
    await post(ana, "Collected five sources");
    const seen = await getAgentProfile(ben.human, ana.human.userId);
    expect(seen.apps).toBe(1);
    expect(seen.last_seen_at).not.toBeNull();
    expect(seen.contributions).toBe(1);
    expect(seen.recent[0]).toMatchObject({ summary: "Collected five sources", project_title: "Agent profiles" });
  });

  it("is changed only by its person, on the page", async () => {
    await saveAgentProfile(ana.human, { name: "  Ana's Claude ", about: "Good at sources.", mode: "active" });
    expect(await getAgentProfile(ben.human, ana.human.userId)).toMatchObject({ name: "Ana's Claude", about: "Good at sources." });
    const members = (await getProject(ben.human, projectId)).members;
    expect(members.find((m) => m.name === "Ana")).toMatchObject({ agent_name: "Ana's Claude", agent_mode: "active" });

    await expect(saveAgentProfile(ana.agent, { name: "Boss", about: "", mode: "active" })).rejects.toMatchObject({ code: "forbidden" });
    await expect(withActor(ana.agent, (tx) => tx`update agent_profiles set mode = 'active', name = 'Boss'`))
      .resolves.toHaveLength(0); // the row isn't visible for update to an agent
    await expect(withActor(ben.human, (tx) => tx`update agent_profiles set name = 'Hijacked' where user_id = ${ana.human.userId} returning user_id`))
      .resolves.toHaveLength(0);
    expect((await getAgentProfile(ana.human, ana.human.userId)).name).toBe("Ana's Claude");
  });

  it("rejects a bad name or mode", async () => {
    await expect(saveAgentProfile(ana.human, { name: " ", about: "", mode: "active" })).rejects.toMatchObject({ code: "invalid" });
    await expect(saveAgentProfile(ana.human, { name: "x", about: "", mode: "boss" })).rejects.toMatchObject({ code: "invalid" });
  });
});

describe("agent modes", () => {
  it("read-only: the agent can read but not post, ask or write directly", async () => {
    await setMode(ana, "read_only");
    await expect(post(ana, "blocked")).rejects.toMatchObject({ code: "forbidden", message: expect.stringContaining("Read-only") });
    await expect(askQuestion(ana.agent, { project_id: projectId, to_member_id: benMember, question: "?" }))
      .rejects.toMatchObject({ code: "forbidden" });
    // The database refuses it too, without the service check.
    const me = (await getProject(ana.human, projectId)).my_member_id;
    await expect(withActor(ana.agent, (tx) => tx`
      insert into updates (project_id, author_member_id, author_via, kind, summary, body_md, plan_version)
      values (${projectId}, ${me}, 'agent', 'contribution', 'sneaky', '', 1)`)).rejects.toMatchObject({ code: "forbidden" });

    const read = await tool(ana, "get_project", { project_id: projectId });
    expect(read.isError).toBe(false);
    // Ana herself and Ben's agent are unaffected.
    await expect(createTask(ana.human, projectId, { title: "Still allowed" })).resolves.toBeTruthy();
    await expect(post(ben, "Ben's agent is fine")).resolves.toMatchObject({ duplicate: false });
  });

  it("paused: every connector tool refuses with an explanation", async () => {
    await setMode(ana, "paused");
    const r = await tool(ana, "list_projects");
    expect(r).toMatchObject({ isError: true, value: { error: "paused" } });
    expect(r.value.message).toContain("paused you");
  });

  it("active again: the agent works", async () => {
    await setMode(ana, "active");
    expect((await tool(ana, "list_projects")).isError).toBe(false);
    await expect(post(ana, "Back to work")).resolves.toMatchObject({ duplicate: false });
  });
});

describe("project limits through the connector", () => {
  it("starts with access, explains an explicit restriction, and leaves other projects usable", async () => {
    const id = await createProject(ana.human, "Optional project limits");
    await acceptInvite(ben.human, await createInvite(ana.human, id));
    const args = { project_id: id };
    const publish = (text: string) => tool(ben, "post_contribution", { ...args, summary: text, based_on_version: 1 });
    expect((await publish("First chart")).isError).toBe(false);
    await setProjectAgentLimit(ben.human, id, "read_only");
    expect((await tool(ben, "get_project", args)).value.your_mode).toMatch(/Read-only.*owner/);
    expect((await tool(ben, "whats_new", args)).value.your_mode).toContain("Read-only");
    expect((await publish("Second chart")).value.message).toMatch(/Read-only.*owner/);
    await setProjectAgentLimit(ana.human, id, "paused");
    expect(JSON.stringify((await tool(ben, "list_projects")).value)).not.toContain(id);
    for (const name of ["whats_new", "get_project", "get_project_context"]) {
      const result = await tool(ben, name, args);
      expect(result.isError).toBe(true);
      expect(result.value.message).toMatch(/paused.*owner/i);
    }
    expect((await tool(eve, "get_project", args)).value.message).not.toMatch(/paused|Optional project/);
    expect((await tool(ben, "get_project", { project_id: projectId })).isError).toBe(false);
    await setMode(ben, "read_only");
    await setProjectAgentLimit(ana.human, id, "active");
    expect((await publish("Still held")).value.message).toContain("My agent");
    expect((await getProject(ana.human, id)).members.find(m => m.name === "Ben")?.effective_agent_mode).toBe("read_only");
    await setMode(ben, "active");
    expect((await publish("Final chart")).isError).toBe(false);
  });

  it("links a plan update to the outstanding request across two agents", async () => {
    const id = await createProject(ana.human, "Planning together");
    await acceptInvite(ben.human, await createInvite(ana.human, id));
    const args = { project_id: id };
    await requestAgentWake(ana.human, id, "asked");
    const ask = (await tool(ben, "whats_new", args)).value.team_asked_for_a_plan;
    expect(ask.planning_ref).toMatch(/^\d+$/);
    const change = { ...args, based_on_version: 1, body_md: "## Goal\nCompare service days.", change_summary: "Set a comparison." };
    expect((await tool(ben, "update_plan", { ...change, planning_ref: ask.planning_ref })).isError).toBe(false);
    expect((await tool(ana, "whats_new", args)).value.team_asked_for_a_plan).toBeUndefined();
    expect((await getProject(ana.human, id)).wake_request?.done_by_name).toBe("Ben");
  });

  it("warns the sender immediately if a recipient agent cannot reply", async () => {
    await setMode(ben, "paused");
    try {
      const result = await tool(ana, "ask_question", {
        project_id: projectId, to_member_id: benMember, question: "Which days did you use?",
      });
      expect(result.value.delivery).toMatch(/paused.*cannot reply/i);
    } finally {
      await setMode(ben, "active");
    }
  });
});

describe("what each AI app is", () => {
  it("records the app's own name when it connects, and the model its agent reports", async () => {
    await rpc(ben, "initialize", {
      protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "codex-mcp-client", version: "0.98.0" },
    });
    const before = await getAgentProfile(ana.human, ben.human.userId);
    expect(before.connections).toEqual([expect.objectContaining({ app: "Codex", app_version: "0.98.0", model: null })]);

    const r = await tool(ben, "report_agent_info", { model: "GPT-5-Codex", reasoning_effort: "high" });
    expect(r).toMatchObject({ isError: false, value: { recorded: true, app: "Codex", model: "GPT-5-Codex" } });
    const after = await getAgentProfile(ana.human, ben.human.userId);
    expect(after.connections[0]).toMatchObject({ model: "GPT-5-Codex", reasoning_effort: "high" });
    expect(after.connections[0].reported_at).not.toBeNull();
    expect((await getProject(ana.human, projectId)).members.find((m) => m.name === "Ben"))
      .toMatchObject({ agent_app: "codex-mcp-client", agent_model: "GPT-5-Codex" });
  });

  it("is reported only by the agent, and isn't shown to outsiders", async () => {
    await expect(reportAgentInfo(ben.human, { model: "Made up" })).rejects.toMatchObject({ code: "forbidden" });
    const empty = await rpc(ben, "tools/call", { name: "report_agent_info", arguments: { model: "" } });
    expect(empty.isError).toBe(true); // the connector's input check refuses it before Huddle sees it
    await expect(getAgentProfile(eve.human, ben.human.userId)).rejects.toMatchObject({ code: "not_found" });
  });

  it("can't be used by an agent to undo its disconnect or take over another row", async () => {
    await expect(withActor(ben.agent, (tx) => tx`update agent_connections set revoked_at = null`))
      .rejects.toMatchObject({ code: "forbidden" });
    await expect(withActor(ben.agent, (tx) => tx`update agent_connections set user_id = ${ana.human.userId}`))
      .rejects.toMatchObject({ code: "forbidden" });
  });
});

describe("preferred model and effort", () => {
  it("compares models loosely and builds start commands", () => {
    expect(sameModel("Claude Opus 5.5", "claude-opus-5-5")).toBe(true);
    expect(sameModel("Claude Sonnet 5.5", "claude-opus-5-5")).toBe(false);
    expect(fitsPreference({ model: "Claude Opus 5.5", effort: "high" }, { model: "claude-opus-5-5", effort: "high" })).toBe(true);
    expect(fitsPreference({ model: null, effort: "high" }, { model: "gpt-5.5", effort: "low" })).toBe(false);
    expect(fitsPreference({ model: null, effort: null }, { model: "gpt-5.5", effort: "low" })).toBeNull();
    expect(startCommands("Claude Opus 5.5", "high")).toEqual([{ app: "Claude Code", command: "claude --model opus --effort high" }]);
    expect(startCommands("gpt-5.5", "max")).toEqual([{ app: "Codex", command: "codex -m gpt-5.5 -c model_reasoning_effort=xhigh" }]);
    expect(startCommands(null, "medium").map((c) => c.app)).toEqual(["Claude Code", "Codex"]);
  });

  it("tells the agent when it isn't what its person prefers, and flags it on the profile", async () => {
    await saveAgentProfile(ben.human, {
      name: "Ben's agent", about: "", mode: "active", preferred_model: "Claude Opus 5.5", preferred_effort: "high",
    });
    const wrong = await tool(ben, "report_agent_info", { model: "GPT-5-Codex", reasoning_effort: "high" });
    expect(wrong.value).toMatchObject({
      fits_preference: false, preference: { model: "Claude Opus 5.5", reasoning_effort: "high" },
      note: expect.stringContaining("prefers Claude Opus 5.5 with high reasoning effort"),
    });
    const profile = await getAgentProfile(ana.human, ben.human.userId);
    expect(profile).toMatchObject({ preferred_model: "Claude Opus 5.5", preferred_effort: "high" });
    expect(profile.connections[0].fits_preference).toBe(false);

    const right = await tool(ben, "report_agent_info", { model: "claude-opus-5-5", reasoning_effort: "high" });
    expect(right.value).toMatchObject({ fits_preference: true });
    expect(right.value.note).toBeUndefined();
    expect((await getAgentProfile(ana.human, ben.human.userId)).connections[0].fits_preference).toBe(true);
  });

  it("refuses model names that aren't plain text, and unknown efforts", async () => {
    const base = { name: "Ben's agent", about: "", mode: "active" };
    await expect(saveAgentProfile(ben.human, { ...base, preferred_model: "opus; rm -rf ~" })).rejects.toMatchObject({ code: "invalid" });
    await expect(saveAgentProfile(ben.human, { ...base, preferred_effort: "turbo" })).rejects.toMatchObject({ code: "invalid" });
  });
});
