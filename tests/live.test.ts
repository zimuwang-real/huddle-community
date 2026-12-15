// The project page's activity check: what changes the marker, and who can read it.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({
  supabaseServer: async () => ({ auth: { getClaims: async () => ({ data: null }) } }),
}));

import { closeDb } from "@/lib/db";
import { GET } from "@/app/p/[id]/activity/route";
import { postContribution, touchConnection } from "@/services/handoff";
import { acceptInvite, createInvite, createProject, createTask, projectActivity } from "@/services/projects";
import { makePerson, superuser, useTestDb, type Person } from "./helpers";

let ana: Person, ben: Person, eve: Person;
let projectId: string;

/** Calls the route as `p` (or signed out) and returns its status and body. */
async function poll(p: Person | null, id = projectId) {
  if (p) process.env.HUDDLE_DEV_USER_ID = p.human.userId;
  else delete process.env.HUDDLE_DEV_USER_ID;
  const res = await GET(new Request(`https://huddle.test/p/${id}/activity`), { params: Promise.resolve({ id }) });
  return { status: res.status, body: await res.json(), cache: res.headers.get("cache-control") };
}

beforeAll(async () => {
  await useTestDb();
  [ana, ben, eve] = await Promise.all(["Ana", "Ben", "Eve"].map(makePerson));
  projectId = await createProject(ana.human, "Live page");
  await acceptInvite(ben.human, await createInvite(ana.human, projectId));
});

afterAll(async () => {
  delete process.env.HUDDLE_DEV_USER_ID;
  await closeDb();
  await superuser.end();
});

describe("project activity", () => {
  it("changes when a teammate's agent posts or a person adds a task, and not otherwise", async () => {
    const start = await projectActivity(ana.human, projectId);
    expect(await projectActivity(ana.human, projectId)).toBe(start);

    await postContribution(ben.agent, { project_id: projectId, summary: "Found three sources", based_on_version: 1 });
    const afterPost = await projectActivity(ana.human, projectId);
    expect(afterPost).not.toBe(start);

    await createTask(ben.human, projectId, { title: "Draft intro" });
    expect(await projectActivity(ana.human, projectId)).not.toBe(afterPost);
  });

  it("changes when an agent checks in for the first time, but not on later check-ins", async () => {
    const now = () => ({ ...ana.agent, issuedAt: Math.floor(Date.now() / 1000) });
    const before = await projectActivity(ben.human, projectId);
    await touchConnection(now());
    const connected = await projectActivity(ben.human, projectId);
    expect(connected).not.toBe(before);
    await touchConnection(now());
    expect(await projectActivity(ben.human, projectId)).toBe(connected);
  });

  it("is only for members", async () => {
    await expect(projectActivity(eve.human, projectId)).rejects.toMatchObject({ code: "not_member" });
  });
});

describe("GET /p/[id]/activity", () => {
  it("returns the marker to a member, uncached", async () => {
    const res = await poll(ana);
    expect(res).toMatchObject({ status: 200, cache: "no-store" });
    expect(res.body.marker).toBe(await projectActivity(ana.human, projectId));
  });

  it("refuses signed-out people, outsiders and unknown projects", async () => {
    expect((await poll(null)).status).toBe(401);
    expect(await poll(eve)).toMatchObject({ status: 404, body: { error: "not_found" } });
    expect((await poll(ana, "00000000-0000-0000-0000-000000000000")).status).toBe(404);
    expect((await poll(ana, "not-a-uuid")).status).toBe(404);
  });
});
