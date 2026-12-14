// Files in the plan: who can add and read them, the limits, and how they're served.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({
  supabaseServer: async () => ({ auth: { getClaims: async () => ({ data: null }) } }),
}));

import { closeDb, withActor } from "@/lib/db";
import { GET } from "@/app/files/[id]/route";
import { POST } from "@/app/p/[id]/files/route";
import { MAX_FILE_BYTES, addAttachment, getAttachment } from "@/services/attachments";
import { acceptInvite, createInvite, createProject, memberEmails } from "@/services/projects";
import { makePerson, superuser, useTestDb, type Person } from "./helpers";

let ana: Person, ben: Person, eve: Person;
let projectId: string;
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

function as(p: Person | null) {
  if (p) process.env.HUDDLE_DEV_USER_ID = p.human.userId;
  else delete process.env.HUDDLE_DEV_USER_ID;
}

async function upload(p: Person | null, file: File, id = projectId) {
  as(p);
  const body = new FormData();
  body.append("file", file);
  const res = await POST(new Request(`https://huddle.test/p/${id}/files`, { method: "POST", body }), { params: Promise.resolve({ id }) });
  return { status: res.status, body: await res.json() };
}

async function fetchFile(p: Person | null, id: string) {
  as(p);
  return GET(new Request(`https://huddle.test/files/${id}`), { params: Promise.resolve({ id }) });
}

beforeAll(async () => {
  await useTestDb();
  [ana, ben, eve] = await Promise.all(["Ana", "Ben", "Eve"].map(makePerson));
  projectId = await createProject(ana.human, "Files");
  await acceptInvite(ben.human, await createInvite(ana.human, projectId));
});

afterAll(async () => {
  delete process.env.HUDDLE_DEV_USER_ID;
  await closeDb();
  await superuser.end();
});

describe("plan files", () => {
  it("lets a member add an image that teammates and their agents can read, and no one else", async () => {
    const { status, body } = await upload(ana, new File([png], "diagram.png", { type: "image/png" }));
    expect(status).toBe(201);
    expect(body).toMatchObject({ name: "diagram.png", type: "image/png", is_image: true, url: `/files/${body.id}` });

    const res = await fetchFile(ben, body.id);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("content-disposition")).toContain("inline");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(png);

    expect((await getAttachment(ben.agent, body.id)).name).toBe("diagram.png");
    expect((await fetchFile(eve, body.id)).status).toBe(404);
    expect((await fetchFile(null, body.id)).status).toBe(401);
    await expect(getAttachment(eve.agent, body.id)).rejects.toMatchObject({ code: "not_found" });
  });

  it("serves files that could run scripts as downloads, inside a sandbox", async () => {
    const { body } = await upload(ana, new File(["<script>alert(1)</script>"], "page.html", { type: "text/html" }));
    expect(body.is_image).toBe(false);
    const res = await fetchFile(ben, body.id);
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename\*=UTF-8''page\.html$/);
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");

    const svg = await upload(ana, new File(["<svg onload='alert(1)'/>"], "x.svg", { type: "image/svg+xml" }));
    expect(svg.body.is_image).toBe(false);
    expect((await fetchFile(ana, svg.body.id)).headers.get("content-disposition")).toMatch(/^attachment/);
  });

  it("refuses outsiders, signed-out people, agents, empty files and files over 2 MB", async () => {
    expect((await upload(eve, new File([png], "a.png", { type: "image/png" }))).status).toBe(404);
    expect((await upload(null, new File([png], "a.png", { type: "image/png" }))).status).toBe(401);
    await expect(addAttachment(ben.agent, projectId, { name: "a.png", type: "image/png", bytes: png }))
      .rejects.toMatchObject({ code: "forbidden" });
    expect((await upload(ana, new File([], "empty.txt", { type: "text/plain" }))).status).toBe(400);
    const big = await upload(ana, new File([new Uint8Array(MAX_FILE_BYTES + 1)], "big.bin"));
    expect(big).toMatchObject({ status: 400, body: { message: expect.stringContaining("Google Drive") } });
  });

  it("stops agents adding files directly in the database too", async () => {
    const [{ id: member }] = await superuser`select id from project_members where project_id = ${projectId} and user_id = ${ben.human.userId}`;
    await expect(withActor(ben.agent, (tx) => tx`
      insert into attachments (project_id, uploader_member_id, name, content_type, size, data)
      values (${projectId}, ${member}, 'x.png', 'image/png', 1, ${Buffer.from([1])})`)).rejects.toMatchObject({ code: "forbidden" });
  });

  it("caps each project at 10 MB", async () => {
    const [{ id: member }] = await superuser`select id from project_members where project_id = ${projectId} and user_id = ${ana.human.userId}`;
    await superuser`
      insert into attachments (project_id, uploader_member_id, name, content_type, size, data)
      select ${projectId}, ${member}, 'filler', 'application/octet-stream', 4194304, '\\x00'::bytea
      from generate_series(1, 2)`;
    const res = await upload(ana, new File([new Uint8Array(MAX_FILE_BYTES)], "more.bin"));
    expect(res).toMatchObject({ status: 400, body: { message: expect.stringContaining("10 MB") } });
  });

  it("gives a member their teammates' emails for sharing a Drive file, and no one else", async () => {
    expect(await memberEmails(ana.human, projectId)).toEqual({ me: "ana@example.com", teammates: ["ben@example.com"] });
    await expect(memberEmails(eve.human, projectId)).rejects.toMatchObject({ code: "not_member" });
  });

  it("keeps file names harmless", async () => {
    const out = await addAttachment(ana.human, projectId, { name: "../../etc/pass\nwd.txt", type: "text/plain; charset=x", bytes: png });
    expect(out.name).toBe(".. .. etc pass wd.txt");
    expect(out.type).toBe("application/octet-stream");
  });
});
