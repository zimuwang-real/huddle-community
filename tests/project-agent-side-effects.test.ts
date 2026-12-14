import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { closeDb } from "@/lib/db";
import * as storage from "@/lib/storage";
import { saveAgentProfile, setProjectAgentLimit } from "@/services/agents";
import { addAttachment, readFileForAgent } from "@/services/attachments";
import { requestHuman } from "@/services/decisions";
import { briefing } from "@/services/briefing";
import { finishFileUpload, listFiles, removeFile, startFileUpload } from "@/services/files";
import { answerQuestion, askQuestion, markRead, whatsNew } from "@/services/handoff";
import { acceptInvite, addTaskNote, createInvite, createProject, createTask, getProject } from "@/services/projects";
import { requestAgentWake, saveWakeup, setWakeFetchForTests } from "@/services/wakeups";
import { makePerson, superuser, useTestDb } from "./helpers";

const fire = vi.fn(async () => Response.json({}));
const files = {
  kind: "local",
  ready: vi.fn(async () => {}),
  uploadTarget: vi.fn(async () => ({ method: "PUT" as const, url: "https://store.test/put", headers: {}, expires_in_seconds: 7200 })),
  stat: vi.fn(async () => ({ size: 3, type: "text/plain" })),
  downloadUrl: vi.fn(async () => "https://store.test/get"),
  read: vi.fn(async () => Buffer.from("abc")),
  write: vi.fn(async () => {}),
  remove: vi.fn(async () => {}),
} satisfies storage.FileStore;

beforeAll(async () => {
  await useTestDb();
  setWakeFetchForTests(fire);
  vi.spyOn(storage, "fileStore").mockReturnValue(files);
});

beforeEach(() => { vi.clearAllMocks(); });

afterAll(async () => {
  vi.restoreAllMocks();
  setWakeFetchForTests(null);
  await closeDb();
  await superuser.end();
});

it("blocks both wake paths before recording an ask or firing, and leaves active projects available", async () => {
  const ana = await makePerson("Ana");
  const project = await createProject(ana.human, "Course report");
  const other = await createProject(ana.human, "Another course");
  await saveWakeup(ana.human, {
    url: "https://api.anthropic.com/v1/claude_code/routines/trig_01TestTask/fire",
    token: "sk-ant-oat01-" + "a".repeat(40), onUpload: true,
  });
  for (const mode of ["read_only", "paused"]) {
    await setProjectAgentLimit(ana.human, project, mode);
    for (const reason of ["context_added", "asked"] as const) {
      await expect(requestAgentWake(ana.human, project, reason)).rejects.toThrow(/No agent was asked to plan/);
    }
  }
  expect(fire).not.toHaveBeenCalled();
  expect(await superuser`select id from wake_requests where project_id = ${project}`).toHaveLength(0);
  await expect(requestAgentWake(ana.human, other, "context_added")).resolves.toMatchObject({ status: "started" });
  expect(fire).toHaveBeenCalledTimes(1);
  await setProjectAgentLimit(ana.human, project, "active");
  await saveAgentProfile(ana.human, { name: "Ana's agent", about: "", mode: "read_only" });
  await expect(requestAgentWake(ana.human, project, "asked")).rejects.toMatchObject({ code: "forbidden" });
  expect(fire).toHaveBeenCalledTimes(1);
});

it("hides pending asks from read-only agents in both hook paths and never revives cancelled asks", async () => {
  const [ben, cy] = await Promise.all(["Ben", "Cy"].map(makePerson));
  const project = await createProject(ben.human, "Campus maps");
  await acceptInvite(cy.human, await createInvite(ben.human, project));
  const { marker } = await briefing(cy.agent);
  await requestAgentWake(ben.human, project, "asked");
  expect((await briefing(cy.agent, marker)).text).toContain("asked agents to plan");
  await saveAgentProfile(cy.human, { name: "Cy's agent", about: "", mode: "read_only" });
  for (const since of [undefined, marker]) {
    expect((await briefing(cy.agent, since)).text).not.toContain("asked agents to plan");
  }
  expect(await whatsNew(cy.agent, project)).not.toHaveProperty("team_asked_for_a_plan");
  expect(await whatsNew(ben.agent, project)).toHaveProperty("team_asked_for_a_plan");
  await setProjectAgentLimit(ben.human, project, "read_only");
  await setProjectAgentLimit(ben.human, project, "active");
  expect(await whatsNew(ben.agent, project)).not.toHaveProperty("team_asked_for_a_plan");
  expect((await briefing(ben.agent, marker)).text).not.toContain("asked agents to plan");
});

it("lets people ask again once an unanswered request expires, even with an older hook marker", async () => {
  const gia = await makePerson("Gia");
  const project = await createProject(gia.human, "Travel survey");
  const { marker } = await briefing(gia.agent);
  await requestAgentWake(gia.human, project, "asked");
  expect((await getProject(gia.human, project)).wake_request).toMatchObject({ done_at: null });
  await superuser`update wake_requests set created_at = now() - interval '8 days' where project_id = ${project}`;
  expect((await getProject(gia.human, project)).wake_request).toBeNull();
  expect(await whatsNew(gia.agent, project)).not.toHaveProperty("team_asked_for_a_plan");
  expect((await briefing(gia.agent, marker)).text).not.toContain("asked agents to plan");
  await expect(requestAgentWake(gia.human, project, "asked")).resolves.toMatchObject({ status: "not_set_up" });
});

it("excludes paused projects from hook text and markers, and preserves read-only receipts without write prompts", async () => {
  const [deb, eli] = await Promise.all(["Deb", "Eli"].map(makePerson));
  const open = await createProject(deb.human, "Field notes");
  const hidden = await createProject(deb.human, "Private design");
  for (const id of [open, hidden]) await acceptInvite(eli.human, await createInvite(deb.human, id));
  const ownerMemberId = (await getProject(eli.human, open)).my_member_id;
  const task = await createTask(eli.human, open, { title: "Map", ownerMemberId });
  const { question_id } = await askQuestion(deb.agent, { project_id: open, to_member_id: ownerMemberId, question: "Which map?" });
  await requestHuman(eli.agent, { project_id: open, question: "Use a walking map?" });
  await setProjectAgentLimit(deb.human, open, "read_only");
  await addTaskNote(deb.human, task, "Check scale");
  const before = await briefing(eli.agent);
  await setProjectAgentLimit(deb.human, hidden, "paused");
  await createTask(deb.human, hidden, { title: "Hidden update" });
  const after = await briefing(eli.agent);
  expect(after.marker).toEqual(before.marker);
  expect(after.text).toContain("Field notes");
  expect(after.text).toContain("read-only");
  expect(after.text).not.toContain(hidden);
  expect(after.text).not.toContain("Private design");
  expect((await briefing(eli.agent, before.marker)).text).toBe("");
  const news = await whatsNew(eli.agent, open);
  expect(news.your_mode).toMatch(/read-only/i);
  expect(news.decisions?.how_to_answer).toContain("Needs you");
  expect(JSON.stringify(news.decisions)).not.toContain("close_request");
  expect(news.tasks?.notes_how).toContain("your person");
  expect(news.tasks?.notes_how).not.toContain("edit_task");
  await expect(answerQuestion(eli.agent, { question_id, answer: "A" })).rejects.toMatchObject({ code: "forbidden" });
  await markRead(eli.agent, open, { messageIds: [question_id], feedCursor: news.next_cursor });
  expect((await whatsNew(eli.agent, open)).inbox).toHaveLength(0);
});

it("rechecks a file's own project before signing, reading, finishing or removing it", async () => {
  const fay = await makePerson("Fay");
  const project = await createProject(fay.human, "Charts");
  const other = await createProject(fay.human, "Another course");
  const input = { project_id: project, name: "chart.txt", size_bytes: 3 };
  const pending = await startFileUpload(fay.agent, input);
  const done = await startFileUpload(fay.agent, { ...input, content_text: "abc" });
  if (!("file_id" in pending && "file" in done)) throw new Error("Expected a pending and a complete file.");
  const id = done.file.file_id;
  await setProjectAgentLimit(fay.human, project, "read_only");
  vi.clearAllMocks();
  await expect(startFileUpload(fay.agent, input)).rejects.toMatchObject({ code: "forbidden" });
  for (const file of [pending.file_id, id]) {
    await expect(finishFileUpload(fay.agent, file)).rejects.toMatchObject({ code: "forbidden" });
    await expect(removeFile(fay.agent, file)).rejects.toMatchObject({ code: "forbidden" });
  }
  expect(storage.fileStore).not.toHaveBeenCalled();
  expect(await readFileForAgent(fay.agent, id)).toMatchObject({ text: "abc" });
  await setProjectAgentLimit(fay.human, project, "paused");
  const plan = await addAttachment(fay.human, project, { name: "data.txt", type: "text/plain", bytes: Buffer.from("xyz") });
  vi.clearAllMocks();
  expect(await listFiles(fay.agent, other, { fileId: id })).toEqual([]);
  for (const file of [plan.id, id]) {
    await expect(readFileForAgent(fay.agent, file)).rejects.toMatchObject({ code: "not_found" });
  }
  await expect(finishFileUpload(fay.agent, pending.file_id)).rejects.toThrow();
  await expect(removeFile(fay.agent, id)).rejects.toThrow();
  expect(storage.fileStore).not.toHaveBeenCalled();
  await expect(finishFileUpload(fay.human, pending.file_id)).resolves.toMatchObject({ file_id: pending.file_id });
});
