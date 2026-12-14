// Connecting an agent by pasting one prompt: the personal key inside it, what
// the key can do at /mcp, and how a person revokes it.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => {
  class Redirect extends Error {
    constructor(public url: string) { super(`redirect ${url}`); }
  }
  return { Redirect };
});
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new nav.Redirect(url); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/supabase/server", () => ({
  supabaseServer: async () => ({ auth: { getClaims: async () => ({ data: null }) } }),
}));

import { closeDb, withActor } from "@/lib/db";
import { createClientKeyAction, createConnectPromptAction, revokeAgentKeyAction } from "@/app/actions";
import { handleMcp } from "@/mcp/handler";
import { saveAgentProfile } from "@/services/agents";
import { createAgentKey, listAgentKeys, revokeAgentKey } from "@/services/keys";
import { acceptInvite, createInvite, createProject, getProject } from "@/services/projects";
import { makePerson, superuser, useTestDb, type Person } from "./helpers";

let ana: Person, ben: Person;
let projectId: string;

/** Calls one connector tool with a bearer token; returns the status and parsed result. */
async function call(token: string, name: string, args: Record<string, unknown> = {}) {
  const res = await handleMcp(new Request("https://huddle.test/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json", accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18", authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }));
  const body = await res.json();
  if (res.status !== 200) return { status: res.status, body };
  return { status: 200, isError: !!body.result.isError, value: JSON.parse(body.result.content[0].text) };
}

const keyIn = (prompt: string) => /hk_[A-Za-z0-9_-]{43}/.exec(prompt)![0];

beforeAll(async () => {
  await useTestDb();
  [ana, ben] = await Promise.all(["Ana", "Ben"].map(makePerson));
  projectId = await createProject(ana.human, "Transit study");
  await acceptInvite(ben.human, await createInvite(ana.human, projectId));
});

afterAll(async () => {
  delete process.env.HUDDLE_DEV_USER_ID;
  await closeDb();
  await superuser.end();
});

describe("the connect prompt", () => {
  it("carries a new key and the setup steps for each app", async () => {
    process.env.HUDDLE_DEV_USER_ID = ana.human.userId;
    const { prompt, error } = await createConnectPromptAction({});
    expect(error).toBeUndefined();
    const key = keyIn(prompt!);
    expect(prompt).toContain("https://huddle.test/mcp");
    expect(prompt).toContain(`claude mcp add --transport http --scope user huddle https://huddle.test/mcp --header "Authorization: Bearer ${key}"`);
    expect(prompt).toContain("[mcp_servers.huddle]");
    expect(prompt).toContain("~/.cursor/mcp.json");

    // Only the hash is stored.
    const [{ count }] = await superuser`select count(*)::int as count from agent_keys where key_hash = ${key} or label = ${key}`;
    expect(count).toBe(0);
    expect(await listAgentKeys(ana.human)).toHaveLength(1);
  });

  it("needs a signed-in person", async () => {
    delete process.env.HUDDLE_DEV_USER_ID;
    expect(await createConnectPromptAction({})).toEqual({ error: "Sign in first." });
    await expect(createAgentKey(ana.agent)).rejects.toMatchObject({ code: "forbidden" });
  });
});

it("creates an app key only for the account shown and a recognized app", async () => {
  const user = await makePerson("Reese");
  delete process.env.HUDDLE_DEV_USER_ID;
  expect(await createClientKeyAction("trae", user.human.userId)).toHaveProperty("error");
  process.env.HUDDLE_DEV_USER_ID = user.human.userId;
  expect(await createClientKeyAction("trae", ana.human.userId)).toHaveProperty("error");
  expect(await createClientKeyAction("__proto__", user.human.userId)).toHaveProperty("error");
  expect(await listAgentKeys(user.human)).toHaveLength(0);
  const result = await createClientKeyAction("gemini", user.human.userId);
  if (!("key" in result)) throw new Error("No key");
  expect((await call(result.key, "list_projects")).value).toEqual([]);
  const rows = await listAgentKeys(user.human);
  expect(rows).toHaveLength(1);
  expect(rows[0].label).toBe("Gemini CLI");
  await revokeAgentKey(user.human, rows[0].id);
});

describe("a key at the connector", () => {
  let key: string, keyId: string;

  beforeAll(async () => {
    ({ key, id: keyId } = await createAgentKey(ben.human));
  });

  it("acts as that person's agent, and the page shows it checked in", async () => {
    const listed = await call(key, "list_projects");
    expect(listed).toMatchObject({ status: 200, isError: false });
    expect(listed.value.map((p: { title: string }) => p.title)).toEqual(["Transit study"]);

    const posted = await call(key, "post_contribution", { project_id: projectId, summary: "Found ridership data", based_on_version: 1 });
    expect(posted.isError).toBe(false);
    const view = await getProject(ana.human, projectId);
    expect(view.members.find((m) => m.name === "Ben")!.agent_last_seen).not.toBeNull();
    const [row] = await superuser`select author_via from updates where id = ${posted.value.contribution_id}`;
    expect(row.author_via).toBe("agent");

    const reported = await call(key, "report_agent_info", { model: "claude-opus-5-5", reasoning_effort: "high" });
    expect(reported.value).toMatchObject({ recorded: true, model: "claude-opus-5-5" });
    expect((await listAgentKeys(ben.human))[0].last_used_at).not.toBeNull();
  });

  it("follows the agent's mode", async () => {
    await saveAgentProfile(ben.human, { name: "Ben's Codex", about: "", mode: "paused" });
    expect((await call(key, "list_projects")).value.error).toBe("paused");
    await saveAgentProfile(ben.human, { name: "Ben's Codex", about: "", mode: "active" });
  });

  it("refuses unknown keys", async () => {
    const res = await call("hk_" + "x".repeat(43), "list_projects");
    expect(res.status).toBe(401);
    expect(res.body.message).toContain("revoked or doesn't exist");
  });

  it("stops working when its person revokes it, and only they can", async () => {
    await expect(revokeAgentKey(ana.human, keyId)).rejects.toMatchObject({ code: "not_found" });
    await expect(withActor(ben.agent, (tx) => tx`select revoke_agent_key(${keyId})`)).rejects.toMatchObject({ code: "forbidden" });
    expect(await listAgentKeys(ana.human)).not.toContainEqual(expect.objectContaining({ id: keyId }));

    process.env.HUDDLE_DEV_USER_ID = ben.human.userId;
    let url = "";
    try {
      const f = new FormData();
      f.set("key_id", keyId);
      await revokeAgentKeyAction(f);
    } catch (e) { url = (e as InstanceType<typeof nav.Redirect>).url; }
    expect(url).toBe("/connect?disconnected=1#apps");

    expect((await call(key, "list_projects")).status).toBe(401);
    expect(await listAgentKeys(ben.human)).toEqual([]);
    const view = await getProject(ana.human, projectId);
    expect(view.members.find((m) => m.name === "Ben")!.agent_last_seen).toBeNull();
  });

  it("can't be looked up by other means: the table is private to its person", async () => {
    await createAgentKey(ana.human);
    expect(await withActor(ben.human, (tx) => tx`select id from agent_keys where user_id = ${ana.human.userId}`)).toHaveLength(0);
    await expect(withActor(ben.human, (tx) => tx`insert into agent_keys (user_id, key_hash) values (${ben.human.userId}, ${"a".repeat(64)})`))
      .rejects.toMatchObject({ code: "forbidden" });
  });

  it("is limited to 10 open keys per person", async () => {
    for (let i = (await listAgentKeys(ana.human)).length; i < 10; i++) await createAgentKey(ana.human);
    await expect(createAgentKey(ana.human)).rejects.toMatchObject({ code: "forbidden" });
  });
});
