// get_project for agents is lighter than the page's view (free-play F10, Nov 15):
// shortened teammates' details, and no plan text when the agent already has that version.
// The project below has the sizes of the free-play run 1 team's project on Friday.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { closeDb } from "@/lib/db";
import { setAgentKeysForTests } from "@/lib/agent-auth";
import { handleMcp } from "@/mcp/handler";
import { getContribution, postContribution, whatsNew } from "@/services/handoff";
import { saveAgentProfile } from "@/services/agents";
import { requestHuman } from "@/services/decisions";
import { acceptInvite, createInvite, createProject, createTask, getProject, getProjectForAgent, savePlan } from "@/services/projects";
import { suggestTasks } from "@/services/setup";
import { makePerson, superuser, useTestDb, type Person } from "./helpers";

const ISSUER = "https://auth.huddle.test/auth/v1";
let sign: (claims: Record<string, unknown>) => Promise<string>;
let ana: Person, ben: Person, cy: Person;
let projectId: string;
const members: Record<string, string> = {};

/** Words of plausible project prose, `n` characters long. */
const prose = (n: number, seed: string) => {
  const words = `${seed} ridership survey evening weekday route stops safety lighting findings sources memo draft section numbers`.split(" ");
  let out = "";
  for (let i = 0; out.length < n; i++) out += `${words[(i * 7) % words.length]} `;
  return out.slice(0, n).trimEnd() + ".";
};

async function tool(p: Person, name: string, args: Record<string, unknown>) {
  const token = await sign({ sub: p.human.userId, role: "authenticated", client_id: p.agent.clientId });
  const res = await handleMcp(new Request("https://huddle.test/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json", accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18", authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }));
  const { result } = await res.json();
  return { text: result.content[0].text as string, value: JSON.parse(result.content[0].text) };
}

beforeAll(async () => {
  await useTestDb();
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  setAgentKeysForTests(createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" }] }), ISSUER);
  sign = (claims) => new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(ISSUER).setIssuedAt().setExpirationTime("10m").sign(privateKey);

  [ana, ben, cy] = await Promise.all(["Ana", "Ben", "Cy"].map(makePerson));
  projectId = await createProject(ana.human, "Late-night buses memo");
  for (const p of [ben, cy]) await acceptInvite(p.human, await createInvite(ana.human, projectId));
  for (const m of (await getProject(ana.human, projectId)).members) members[m.name] = m.id;
  // Run 1's plan v4 was 7,307 characters; its 20 tasks had 104-438 character descriptions;
  // its 21 contributions had 145-1,083 character summaries; 5 decisions.
  await savePlan(ana.human, projectId, `## Question\n${prose(7300, "plan")}`, "Plan v2");
  const owners = [members.Ana, members.Ben, members.Cy];
  for (let i = 0; i < 17; i++) {
    await createTask(ana.human, projectId, { title: `Task ${i + 1}`, description: prose(104 + i * 20, `task${i}`), ownerMemberId: owners[i % 3] });
  }
  await suggestTasks(cy.agent, { project_id: projectId, tasks: [0, 1, 2].map((i) => ({ title: `Suggested ${i}`, description: prose(300, `s${i}`), owner_member_id: members.Ben })) });
  const people = [ana, ben, cy];
  for (let i = 0; i < 21; i++) {
    await postContribution(people[i % 3].agent, { project_id: projectId, summary: prose(145 + i * 45, `c${i}`), based_on_version: 2 });
  }
  for (let i = 0; i < 5; i++) {
    await requestHuman(people[i % 3].agent, { project_id: projectId, question: prose(90, `q${i}`), context: prose(300, `ctx${i}`) });
  }
});

afterAll(async () => {
  await closeDb();
  await superuser.end();
});

describe("get_project for agents", () => {
  it("is lighter by default, and much lighter when the plan hasn't changed", async () => {
    const full = JSON.stringify(await getProjectForAgent(ben.agent, projectId, { full: true })).length;
    const light = JSON.stringify(await getProjectForAgent(ben.agent, projectId)).length;
    const seen = JSON.stringify(await getProjectForAgent(ben.agent, projectId, { planVersionSeen: 2 })).length;
    console.log(`get_project payload (characters): before ${full}, by default ${light}, with plan_version_seen ${seen}`);
    expect(light).toBeLessThan(full * 0.8);
    expect(seen).toBeLessThan(full * 0.6);
  });

  it("leaves out only an unchanged plan's text", async () => {
    const seen = await getProjectForAgent(ben.agent, projectId, { planVersionSeen: 2 });
    expect(seen.plan).toMatchObject({ version: 2, unchanged: true });
    expect(seen.plan.body_md).toBeUndefined();
    const stale = await getProjectForAgent(ben.agent, projectId, { planVersionSeen: 1 });
    expect(stale.plan.body_md).toContain("## Question");
    expect((stale.plan as { unchanged?: boolean }).unchanged).toBeUndefined();
  });

  it("keeps your own tasks and open suggestions whole, and shortens the rest", async () => {
    const view = await getProjectForAgent(ben.agent, projectId);
    const page = await getProject(ben.human, projectId);
    for (const t of view.tasks) {
      const original = page.tasks.find((p) => p.id === t.id)!;
      if (t.owner_member_id === members.Ben || t.suggestion) expect(t.description_md).toBe(original.description_md);
      else expect(t.description_md.length).toBeLessThanOrEqual(120);
    }
    expect(view.tasks.some((t) => t.description_md.endsWith("…"))).toBe(true);
    const summaries = view.recent_contributions as unknown as { id: string; summary: string }[];
    const longest = summaries.reduce((a, c) => (c.summary.length > a.summary.length ? c : a));
    expect(longest.summary.length).toBeLessThanOrEqual(160);
    // The full text is one call away.
    expect(((await getContribution(ben.agent, longest.id)) as unknown as { summary: string }).summary.length).toBeGreaterThan(160);
  });

  it("through the connector: old calls still work, and plan_version_seen skips the plan", async () => {
    const plain = await tool(ben, "get_project", { project_id: projectId });
    expect(plain.value.plan.body_md).toContain("## Question");
    expect(plain.value.members.length).toBe(3);
    const again = await tool(ben, "get_project", { project_id: projectId, plan_version_seen: plain.value.plan.version });
    expect(again.value.plan).toMatchObject({ version: 2, unchanged: true });
    const everything = await tool(ben, "get_project", { project_id: projectId, full: true });
    console.log(`get_project over the connector (bytes): before ${everything.text.length}, by default ${plain.text.length}, repeat with plan_version_seen ${again.text.length}`);
    expect(again.text.length).toBeLessThan(everything.text.length * 0.6);
  });
});

describe("an agent its person set to Read-only (live test finding 8)", () => {
  it("is told so in get_project and whats_new, with where its person changes it", async () => {
    expect((await getProjectForAgent(cy.agent, projectId) as { your_mode?: string }).your_mode).toBeUndefined();
    await saveAgentProfile(cy.human, { name: "Cy's agent", about: "", mode: "read_only" });
    const view = await getProjectForAgent(cy.agent, projectId) as { your_mode?: string };
    expect(view.your_mode).toContain("Read-only");
    expect(view.your_mode).toContain("/agents/me");
    expect((await whatsNew(cy.agent, projectId) as { your_mode?: string }).your_mode).toContain("My agent (/agents/me");
    expect((await getProject(cy.human, projectId) as { your_mode?: string }).your_mode).toBeUndefined();
    await saveAgentProfile(cy.human, { name: "Cy's agent", about: "", mode: "active" });
    expect((await whatsNew(cy.agent, projectId) as { your_mode?: string }).your_mode).toBeUndefined();
  });
});
