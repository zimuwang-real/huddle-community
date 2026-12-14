// Shared files (migration 0019): people and agents share files with their team, kept outside the
// database. These run against the local folder store, which signs links the way Storage does.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({
  supabaseServer: async () => ({ auth: { getClaims: async () => ({ data: null }) } }),
}));

import { closeDb, withActor } from "@/lib/db";
import { GET as getFileRoute } from "@/app/files/[id]/route";
import { GET as getBlob, PUT as putBlob } from "@/app/blob/[token]/route";
import { POST as sharedFilesRoute } from "@/app/p/[id]/shared-files/route";
import { buildMcpServer } from "@/mcp/server";
import { addAttachment, readFileForAgent } from "@/services/attachments";
import { saveAgentProfile } from "@/services/agents";
import { addDriveFile, finishFileUpload, isDriveLink, listFiles, removeFile, startFileUpload } from "@/services/files";
import { whatsNew } from "@/services/handoff";
import { acceptInvite, createInvite, createProject, getProjectForAgent } from "@/services/projects";
import { fileStore, NOT_SET_UP, resetFileStoreForTests, secretKeyProblem, sharingOffMessage, signBlob, storeKind } from "@/lib/storage";
import { makePerson, superuser, useTestDb, type Person } from "./helpers";

let ana: Person, ben: Person, eve: Person;
let projectId: string;
let dir: string;

function as(p: Person | null) {
  if (p) process.env.HUDDLE_DEV_USER_ID = p.human.userId;
  else delete process.env.HUDDLE_DEV_USER_ID;
}

const tokenOf = (url: string) => decodeURIComponent(new URL(url).pathname.split("/blob/")[1]);

async function put(url: string, bytes: Uint8Array, type = "application/octet-stream") {
  const token = tokenOf(url);
  return putBlob(new Request(url, { method: "PUT", body: bytes as unknown as BodyInit, headers: { "content-type": type } }), { params: Promise.resolve({ token }) });
}

async function get(url: string) {
  const token = tokenOf(url);
  return getBlob(new Request(url), { params: Promise.resolve({ token }) });
}

beforeAll(async () => {
  await useTestDb();
  dir = mkdtempSync(join(tmpdir(), "huddle-files-"));
  process.env.HUDDLE_FILES_DIR = dir;
  delete process.env.SUPABASE_SECRET_KEY;
  resetFileStoreForTests();
  [ana, ben, eve] = await Promise.all(["Ana", "Ben", "Eve"].map(makePerson));
  projectId = await createProject(ana.human, "Shared files");
  await acceptInvite(ben.human, await createInvite(ana.human, projectId));
});

afterAll(async () => {
  delete process.env.HUDDLE_DEV_USER_ID;
  delete process.env.HUDDLE_FILES_DIR;
  rmSync(dir, { recursive: true, force: true });
  await closeDb();
  await superuser.end();
});

describe("where files are kept", () => {
  it("uses Storage with a key, a local folder on a local database, and nothing otherwise", () => {
    expect(storeKind({ SUPABASE_SECRET_KEY: "sb_secret_x", DATABASE_URL: "postgresql://x@db.example.com/p" })).toBe("supabase");
    expect(storeKind({ DATABASE_URL: "postgresql://postgres@127.0.0.1:5432/x" })).toBe("local");
    expect(storeKind({ DATABASE_URL: "postgresql://postgres@127.0.0.1:5432/x", VERCEL: "1" })).toBe(null);
    expect(storeKind({ DATABASE_URL: "postgresql://example@db.example.org:6543/postgres" })).toBe(null);
    expect(fileStore()?.kind).toBe("local");
  });

  it("switches sharing off, and says why, when the key isn't a secret key (live check, Nov 19)", () => {
    const jwt = (role: string) => `x.${Buffer.from(JSON.stringify({ role })).toString("base64url")}.y`;
    expect(secretKeyProblem("sb_secret_abc")).toBeNull();
    expect(secretKeyProblem(" sb_secret_abc\n")).toBeNull();
    expect(secretKeyProblem(jwt("service_role"))).toBeNull();
    expect(secretKeyProblem("sb_publishable_abc")).toMatch(/holds a publishable key.*sb_secret_.*Secret keys/);
    expect(secretKeyProblem(jwt("anon"))).toMatch(/legacy "anon" key/);
    expect(secretKeyProblem("hello")).toMatch(/doesn't look like a Supabase secret key/);
    expect(secretKeyProblem("sb_publishable_abc")).not.toContain("abc");

    const remote = { DATABASE_URL: "postgresql://x@db.example.com/p" };
    expect(storeKind({ ...remote, SUPABASE_SECRET_KEY: "sb_publishable_abc" })).toBe(null);
    expect(sharingOffMessage({ ...remote, SUPABASE_SECRET_KEY: "sb_publishable_abc" })).toMatch(/publishable key/);
    expect(sharingOffMessage(remote)).toBe(NOT_SET_UP);
  });
});

describe("when Storage can't take files", () => {
  it("records nothing, so no hidden upload lingers or counts toward the project's space", async () => {
    const count = async () => Number((await superuser`select count(*) from attachments where project_id = ${projectId}`)[0].count);
    const before = await count();
    const blocker = join(dir, "not-a-folder");
    writeFileSync(blocker, "x");
    process.env.HUDDLE_FILES_DIR = join(blocker, "files");
    try {
      await expect(startFileUpload(ana.human, { project_id: projectId, name: "a.csv", size_bytes: 10 })).rejects.toThrow();
      await expect(startFileUpload(ana.human, { project_id: projectId, name: "b.txt", content_text: "hi" })).rejects.toThrow();
    } finally {
      process.env.HUDDLE_FILES_DIR = dir;
    }
    expect(await count()).toBe(before);
  });
});

describe("sharing a file", () => {
  it("lets a person upload through a signed link; teammates list and open it, outsiders can't", async () => {
    const bytes = new TextEncoder().encode("%PDF-1.4 pretend report");
    const started = await startFileUpload(ana.human, { project_id: projectId, name: "report.pdf", size_bytes: bytes.length, note: "Week 3 draft" });
    expect(started).toMatchObject({ upload: { method: "PUT", headers: { "content-type": "application/pdf" } } });
    if (!("file_id" in started)) throw new Error("expected an upload link");
    expect(started.curl).toContain("--data-binary @");
    // A sandbox without network (Codex's default) is told what to do instead (live check, Nov 19).
    expect(started.project_page).toBe(`https://huddle.test/p/${projectId}`);
    expect(started.then).toMatch(/Could not resolve host.*network access.*Files section.*https:\/\/huddle\.test\/p\//);

    // Not listed until it's finished, and finishing before the upload says what to do.
    expect(await listFiles(ben.human, projectId)).toEqual([]);
    await expect(finishFileUpload(ana.human, started.file_id)).rejects.toThrow(/doesn't have the file yet/);

    expect((await put(started.upload.url, bytes, "application/pdf")).status).toBe(201);
    // The same link can't overwrite it.
    expect((await put(started.upload.url, bytes)).status).toBe(409);
    const file = await finishFileUpload(ana.human, started.file_id);
    expect(file).toMatchObject({ name: "report.pdf", type: "application/pdf", size: bytes.length, note: "Week 3 draft",
      added_by: "Ana", added_via: "human", added_by_you: true, link: `/files/${started.file_id}`,
      open_url: `https://huddle.test/files/${started.file_id}` });

    const forBen = await listFiles(ben.human, projectId);
    expect(forBen.map((f) => f.file_id)).toEqual([started.file_id]);
    expect(forBen[0].added_by_you).toBe(false);
    await expect(listFiles(eve.human, projectId)).resolves.toEqual([]);
    await expect(readFileForAgent(eve.agent, started.file_id)).rejects.toThrow(/No such file/);

    // The page link redirects members to a short-lived link that serves the bytes.
    as(ben);
    const res = await getFileRoute(new Request(`https://huddle.test/files/${started.file_id}`), { params: Promise.resolve({ id: started.file_id }) });
    expect(res.status).toBe(302);
    const served = await get(res.headers.get("location")!);
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("application/pdf");
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(bytes);
    as(eve);
    const refused = await getFileRoute(new Request(`https://huddle.test/files/${started.file_id}`), { params: Promise.resolve({ id: started.file_id }) });
    expect(refused.status).toBe(404);

    // The team hears about it.
    const news = await whatsNew(ben.agent, projectId);
    expect(JSON.stringify(news)).toContain("file_added");
  });

  it("saves an agent's text file in one step and reads it back with a download command", async () => {
    const res = await startFileUpload(ben.agent, { project_id: projectId, name: "survey.csv", content_text: "stop,riders\nA,12\nB,30\n" });
    if (!("file" in res)) throw new Error("expected a saved file");
    expect(res.file).toMatchObject({ name: "survey.csv", type: "text/csv", added_by: "Ben", added_via: "agent" });
    const read = await readFileForAgent(ana.agent, res.file.file_id);
    expect(read).toMatchObject({ kind: "text", text: expect.stringContaining("B,30") });
    expect(read.download?.curl).toMatch(/^curl -fsSL -o 'survey.csv' '.+\/blob\//);
  });

  it("gives other types a download command instead of their content, and opens them as downloads", async () => {
    const zip = new Uint8Array([0x50, 0x4b, 3, 4, 9, 9]);
    const started = await startFileUpload(ana.agent, { project_id: projectId, name: "code.zip", size_bytes: zip.length, local_path: "/tmp/code.zip" });
    if (!("file_id" in started)) throw new Error("expected an upload link");
    expect(started.curl).toContain("@'/tmp/code.zip'");
    await put(started.upload.url, zip);
    await finishFileUpload(ana.agent, started.file_id);
    const read = await readFileForAgent(ben.agent, started.file_id);
    expect(read.kind).toBe("none");
    const served = await get(read.download!.url);
    expect(served.headers.get("content-disposition")).toContain("attachment");
    expect(served.headers.get("content-type")).toBe("application/octet-stream");
  });

  it("refuses files over 5 MB, a full project, and a read-only agent", async () => {
    await expect(startFileUpload(ana.human, { project_id: projectId, name: "big.mov", size_bytes: 6 * 1024 * 1024 }))
      .rejects.toThrow(/up to 5 MB/);
    await expect(startFileUpload(ben.agent, { project_id: projectId, name: "a.md", content_text: "x".repeat(201 * 1024) }))
      .rejects.toThrow(/200 KB/);
    await expect(startFileUpload(eve.human, { project_id: projectId, name: "x.txt", content_text: "hi" })).rejects.toThrow(/no such project/i);

    const other = await createProject(ana.human, "Full project");
    await superuser`insert into attachments (project_id, uploader_member_id, name, content_type, size, storage_path, status)
      select ${other}, m.id, 'old-' || g, 'application/zip', 25800000, ${other}::text || '/' || gen_random_uuid(), 'ready'
      from project_members m, generate_series(1, 10) g where m.project_id = ${other}`;
    await expect(startFileUpload(ana.human, { project_id: other, name: "one-more.zip", size_bytes: 5_000_000 }))
      .rejects.toThrow(/used 246 MB of its 250 MB/);
    // Plan images don't count shared files against their own 10 MB.
    await expect(addAttachment(ana.human, other, { name: "d.png", type: "image/png", bytes: new Uint8Array([1, 2, 3]) })).resolves.toBeTruthy();

    await saveAgentProfile(ben.human, { name: "Ben's agent", about: "", mode: "read_only" });
    await expect(startFileUpload(ben.agent, { project_id: projectId, name: "x.txt", content_text: "hi" })).rejects.toThrow(/Read-only/);
    await saveAgentProfile(ben.human, { name: "Ben's agent", about: "", mode: "active" });
  });

  it("lets whoever added a file (or their agent) remove it, and nobody else", async () => {
    const res = await startFileUpload(ben.human, { project_id: projectId, name: "notes.md", content_text: "# Notes" });
    if (!("file" in res)) throw new Error("expected a saved file");
    const id = res.file.file_id;
    await expect(removeFile(ana.agent, id)).rejects.toThrow(/only Ben \(who added it\) or their agent/);
    await expect(removeFile(ben.agent, id)).resolves.toMatchObject({ removed: true });
    expect((await listFiles(ana.human, projectId)).map((f) => f.file_id)).not.toContain(id);
    await expect(readFileForAgent(ana.agent, id)).rejects.toThrow(/removed/);
    await expect(removeFile(ben.human, id)).rejects.toThrow(/no such file/);
    // A plan image stays with the plan's history.
    const img = await addAttachment(ana.human, projectId, { name: "p.png", type: "image/png", bytes: new Uint8Array([1, 2]) });
    await expect(removeFile(ana.human, img.id)).rejects.toThrow(/plan's history/);
  });

  it("refuses forged and expired links", async () => {
    const path = `${projectId}/${crypto.randomUUID()}`;
    const forged = signBlob({ op: "get", path, exp: Math.floor(Date.now() / 1000) + 60 }).replace(/.$/, (c) => (c === "A" ? "B" : "A"));
    expect((await getBlob(new Request("https://huddle.test/blob/x"), { params: Promise.resolve({ token: forged }) })).status).toBe(404);
    const expired = signBlob({ op: "get", path, exp: Math.floor(Date.now() / 1000) - 1 });
    expect((await getBlob(new Request("https://huddle.test/blob/x"), { params: Promise.resolve({ token: expired }) })).status).toBe(404);
    const wrongOp = signBlob({ op: "get", path, exp: Math.floor(Date.now() / 1000) + 60 });
    expect((await putBlob(new Request("https://huddle.test/blob/x", { method: "PUT", body: "x" }), { params: Promise.resolve({ token: wrongOp }) })).status).toBe(404);
  });
});

describe("on the page and for agents", () => {
  it("uploads from the page in two steps", async () => {
    as(ana);
    const call = (body: object) => sharedFilesRoute(new Request(`https://huddle.test/p/${projectId}/shared-files`, {
      method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" },
    }), { params: Promise.resolve({ id: projectId }) });
    const start = await call({ step: "start", name: "slides.pptx", size: 4, type: "", note: "" });
    expect(start.status).toBe(201);
    const started = await start.json();
    expect(started.upload.headers["content-type"]).toBe("application/vnd.openxmlformats-officedocument.presentationml.presentation");
    await put(started.upload.url, new Uint8Array([1, 2, 3, 4]));
    const done = await call({ step: "finish", file_id: started.file_id });
    expect(done.status).toBe(200);
    expect(await done.json()).toMatchObject({ name: "slides.pptx", size: 4 });
    as(eve);
    expect((await call({ step: "start", name: "x.txt", size: 2 })).status).toBe(404);
  });

  it("shows recent files in get_project and has the file tools", async () => {
    const view = await getProjectForAgent(ben.agent, projectId) as unknown as { page_url: string; files: { name: string; link: string; open_url: string }[] };
    expect(view.page_url).toBe(`https://huddle.test/p/${projectId}`);
    expect(view.files.every((f) => f.open_url === `https://huddle.test${f.link}`)).toBe(true);
    expect(view.files.map((f) => f.name)).toEqual(expect.arrayContaining(["report.pdf", "survey.csv", "slides.pptx"]));
    expect(view.files.map((f) => f.name)).not.toContain("notes.md");
    const tools = Object.keys((buildMcpServer(ben.agent) as unknown as { _registeredTools: Record<string, unknown> })._registeredTools);
    expect(tools).toEqual(expect.arrayContaining(["start_file_upload", "finish_file_upload", "list_files", "remove_file", "get_file"]));

    // get_file names the file's full address for the person.
    const getFile = (buildMcpServer(ben.agent) as unknown as { _registeredTools: Record<string, { handler: (a: unknown, e: unknown) => Promise<{ content: { type: string; text?: string }[] }> }> })._registeredTools.get_file;
    const survey = view.files.find((f) => f.name === "survey.csv")!;
    const out = await getFile.handler({ file: survey.link }, {});
    expect(out.content[0].text).toContain(`In Huddle (for your person): ${survey.open_url}`);
  });
});

describe("files over 5 MB, in the uploader's Google Drive (migration 0020)", () => {
  const MB = 1024 * 1024;
  const video = "https://drive.google.com/file/d/abc123/view?usp=drivesdk";

  it("lists a Drive file for the team, and its link opens Drive", async () => {
    const file = await addDriveFile(ana.human, { project_id: projectId, name: "site-visit.mp4", size_bytes: 3000 * MB, content_type: "video/mp4", url: video, note: "Raw footage" });
    expect(file).toMatchObject({ name: "site-visit.mp4", size: 3000 * MB, size_text: "3000.0 MB", in_google_drive: true, open_url: video, added_via: "human" });
    expect(file.link).toBe(`/files/${file.file_id}`);

    // Teammates and their agents see it; whats_new tells them it's in Drive.
    const seen = (await listFiles(ben.agent, projectId)).find((f) => f.file_id === file.file_id);
    expect(seen).toMatchObject({ in_google_drive: true, open_url: video, added_by_you: false });
    expect(JSON.stringify(await whatsNew(ben.agent, projectId))).toContain("in_google_drive");
    const view = await getProjectForAgent(ben.agent, projectId) as unknown as { files: { name: string; in_google_drive?: boolean }[] };
    expect(view.files.find((f) => f.name === "site-visit.mp4")?.in_google_drive).toBe(true);
    expect(view.files.find((f) => f.name === "survey.csv")).not.toHaveProperty("in_google_drive");

    // /files/<id> sends members to Drive; others get nothing.
    as(ben);
    const res = await getFileRoute(new Request(`https://huddle.test${file.link}`), { params: Promise.resolve({ id: file.file_id }) });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(video);
    as(eve);
    expect((await getFileRoute(new Request(`https://huddle.test${file.link}`), { params: Promise.resolve({ id: file.file_id }) })).status).toBe(404);
    as(null);

    // An agent opening it gets the Drive link and what to do, not a download.
    const read = await readFileForAgent(ben.agent, file.link);
    expect(read).toMatchObject({ kind: "none", google_drive_url: video });
    expect(read.download).toBeUndefined();
    if (read.kind === "none") expect(read.note).toMatch(/Ana's Google Drive.*can't read or download/);

    // Adding the same link again doesn't list it twice.
    const again = await addDriveFile(ana.human, { project_id: projectId, name: "site-visit.mp4", size_bytes: 3000 * MB, url: video });
    expect(again.file_id).toBe(file.file_id);
  });

  it("doesn't count toward the project's 250 MB or the plan's 10 MB", async () => {
    await addDriveFile(ana.human, { project_id: projectId, name: "big-data.zip", size_bytes: 900 * MB, url: "https://drive.google.com/file/d/big1/view" });
    const started = await startFileUpload(ana.agent, { project_id: projectId, name: "small.csv", content_text: "a,b\n1,2\n" });
    expect("file" in started).toBe(true);
    await expect(addAttachment(ana.human, projectId, { name: "pic.png", type: "image/png", bytes: new Uint8Array(1000) })).resolves.toMatchObject({ name: "pic.png" });
  });

  it("refuses links that aren't Google Drive's, and outsiders", async () => {
    expect(isDriveLink(video)).toBe(true);
    expect(isDriveLink("https://docs.google.com/presentation/d/xyz/edit")).toBe(true);
    expect(isDriveLink("https://evil.example.com/drive.google.com/x")).toBe(false);
    expect(isDriveLink("javascript:alert(1)")).toBe(false);
    expect(isDriveLink("http://drive.google.com/file/d/x")).toBe(false);
    await expect(addDriveFile(ana.human, { project_id: projectId, name: "x.mp4", size_bytes: 30 * MB, url: "https://example.com/x.mp4" })).rejects.toThrow(/isn't a Google Drive link/);
    await expect(addDriveFile(eve.human, { project_id: projectId, name: "x.mp4", size_bytes: 30 * MB, url: "https://drive.google.com/file/d/e/view" })).rejects.toThrow();
    // The database refuses a link with a script scheme even without the app's check.
    await expect(superuser`insert into attachments (project_id, uploader_member_id, name, content_type, size, drive_url)
      select ${projectId}, id, 'x', 'text/plain', 1, 'javascript:alert(1)' from project_members where project_id = ${projectId} limit 1`).rejects.toThrow(/attachments_drive_url_check/);
  });

  it("is removed from Files by whoever added it, and stays in their Drive", async () => {
    const file = await addDriveFile(ben.human, { project_id: projectId, name: "talk.mov", size_bytes: 80 * MB, url: "https://drive.google.com/file/d/talk/view" });
    await expect(removeFile(ana.human, file.file_id)).rejects.toThrow(/only Ben/);
    const out = await removeFile(ben.agent, file.file_id);
    expect(out).toMatchObject({ removed: true });
    expect(out.note).toMatch(/still in its owner's Google Drive/);
    expect((await listFiles(ana.human, projectId)).map((f) => f.file_id)).not.toContain(file.file_id);
  });

  it("tells an agent with a file over 5 MB to have its person add it on the page", async () => {
    await expect(startFileUpload(ben.agent, { project_id: projectId, name: "footage.mp4", size_bytes: 6 * MB }))
      .rejects.toThrow(new RegExp(`Files section of the project page \\(https://huddle.test/p/${projectId}\\).*Google Drive`));
  });

  it("keeps 5–25 MB files shared before the limit came down, and the database refuses new ones", async () => {
    const [m] = await superuser`select id from project_members where project_id = ${projectId} limit 1`;
    await superuser`insert into attachments (project_id, uploader_member_id, name, content_type, size, storage_path, status)
      values (${projectId}, ${m.id}, 'old-report.pdf', 'application/pdf', 20000000, ${projectId}::text || '/' || gen_random_uuid(), 'ready')`;
    expect((await listFiles(ana.human, projectId)).map((f) => f.name)).toContain("old-report.pdf");
    await expect(withActor(ana.human, (tx) => tx`select start_file_upload(${projectId}, 'big.pdf', 'application/pdf', ${6 * MB}, null, null)`))
      .rejects.toThrow(/up to 5 MB/);
  });

  it("is listed from the page's Share a file form", async () => {
    as(ana);
    const res = await sharedFilesRoute(new Request(`https://huddle.test/p/${projectId}/shared-files`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ step: "drive", name: "lecture.mp4", size: 60 * MB, type: "video/mp4", url: "https://drive.google.com/file/d/lec/view", note: "" }),
    }), { params: Promise.resolve({ id: projectId }) });
    as(null);
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ name: "lecture.mp4", in_google_drive: true });
  });
});
