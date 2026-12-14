// Migration 0015: tasks belong to their owner (F1), whole-team questions collect everyone's
// answer (F2), due dates, hand-offs and withdrawn suggestions (F4), the page's plan save
// checks the version (live 2), and read-only agents are told so (live 8).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { closeDb, withActor } from "@/lib/db";
import { setAgentKeysForTests } from "@/lib/agent-auth";
import { handleMcp } from "@/mcp/handler";
import { saveAgentProfile } from "@/services/agents";
import { answerDecision, closeDecision } from "@/services/decisions";
import { forYou } from "@/services/for-you";
import {
  acceptInvite, answerTaskOffer, createInvite, createProject, createTask, getProject, offerTask, savePlan, setTaskDue,
  setTaskState, withdrawSuggestion,
} from "@/services/projects";
import { makePerson, superuser, useTestDb, type Person } from "./helpers";

const ISSUER = "https://auth.huddle.test/auth/v1";
let sign: (claims: Record<string, unknown>) => Promise<string>;
let ana: Person, ben: Person, cleo: Person, eve: Person;
let projectId: string, anaM: string, benM: string, cleoM: string;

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

const task = async (id: string) => (await getProject(ana.human, projectId)).tasks.find((t) => t.id === id)!;
const decision = async (id: string) => (await getProject(ana.human, projectId)).decisions.find((d) => d.id === id)!;
/** A date some days from now (YYYY-MM-DD, UTC). Due dates must be from today on, so a fixed date breaks once it passes. */
const daysFromNow = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  await useTestDb();
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  setAgentKeysForTests(createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" }] }), ISSUER);
  sign = (claims) => new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(ISSUER).setIssuedAt().setExpirationTime("10m").sign(privateKey);
  [ana, ben, cleo, eve] = await Promise.all(["Ana", "Ben", "Cleo", "Eve"].map(makePerson));
  projectId = await createProject(ana.human, "Owners");
  await acceptInvite(ben.human, await createInvite(ana.human, projectId));
  await acceptInvite(cleo.human, await createInvite(ana.human, projectId));
  const view = await getProject(ana.human, projectId);
  anaM = view.my_member_id;
  benM = view.members.find((m) => m.name === "Ben")!.id;
  cleoM = view.members.find((m) => m.name === "Cleo")!.id;
});

afterAll(async () => {
  await closeDb();
  await superuser.end();
});

describe("a task belongs to its owner (F1, database half)", () => {
  it("lets only the owner change it, or anyone while it's unowned", async () => {
    const anas = await createTask(ana.human, projectId, { title: "Survey", ownerMemberId: anaM });
    const open = await createTask(ana.human, projectId, { title: "Slides" });
    expect((await task(anas)).state).toBe("accepted");

    // Ben's page can't move Ana's task, through the service or with a direct update.
    await expect(setTaskState(ben.human, anas, "done")).rejects.toMatchObject({ code: "forbidden", message: expect.stringContaining("only Ana can change it") });
    await expect(withActor(ben.human, (tx) => tx`update tasks set state = 'done' where id = ${anas}`)).rejects.toMatchObject({ code: "forbidden" });
    await expect(withActor(ben.human, (tx) => tx`update tasks set owner_member_id = ${benM} where id = ${anas}`)).rejects.toMatchObject({ code: "forbidden" });
    expect((await task(anas)).state).toBe("accepted");

    await setTaskState(ana.human, anas, "in_progress");
    await setTaskState(ben.human, open, "in_progress");
    expect([(await task(anas)).state, (await task(open)).state]).toEqual(["in_progress", "in_progress"]);
  });

  it("gives a teammate a task only as a suggestion they accept", async () => {
    // The page adds it as proposed, for Ben to accept.
    const forBen = await createTask(ana.human, projectId, { title: "Data cleaning", ownerMemberId: benM });
    expect(await task(forBen)).toMatchObject({ state: "proposed", owner_name: "Ben" });
    // Taking an unowned task for a teammate as accepted is refused too.
    const open = await createTask(ana.human, projectId, { title: "Poster" });
    await expect(withActor(ana.human, (tx) => tx`update tasks set owner_member_id = ${benM}, state = 'accepted' where id = ${open}`))
      .rejects.toMatchObject({ code: "forbidden" });
    await setTaskState(ben.human, forBen, "accepted");
    expect((await task(forBen)).state).toBe("accepted");
  });
});

describe("due dates, hand-offs and withdrawn suggestions (F4)", () => {
  let survey: string;

  it("sets a due date: the owner, their agent, or anyone for an unowned task", async () => {
    survey = await createTask(ana.human, projectId, { title: "Run the survey", ownerMemberId: anaM });
    const r = await call(ana, "set_task_due_date", { task_id: survey, due: daysFromNow(10), time_zone: "UTC" });
    expect(r.isError).toBe(false);
    expect((await task(survey)).due_at?.toISOString()).toBe(`${daysFromNow(10)}T23:59:00.000Z`);
    await setTaskDue(ana.human, survey, new Date(`${daysFromNow(12)}T23:59:00Z`));
    expect((await task(survey)).due_at?.toISOString()).toBe(`${daysFromNow(12)}T23:59:00.000Z`);

    expect((await call(ben, "set_task_due_date", { task_id: survey, due: daysFromNow(5), time_zone: "UTC" })).value)
      .toMatchObject({ error: "forbidden", message: expect.stringContaining("only Ana") });
    await expect(setTaskDue(ben.human, survey, null)).rejects.toMatchObject({ code: "forbidden" });
    await expect(setTaskDue(ana.human, survey, new Date("2020-01-01"))).rejects.toMatchObject({ code: "invalid" });

    const open = await createTask(ana.human, projectId, { title: "Book a room" });
    await setTaskDue(ben.human, open, new Date(`${daysFromNow(14)}T23:59:00Z`));
    await call(ana, "set_task_due_date", { task_id: survey, due: null });
    expect((await task(survey)).due_at).toBeNull();
  });

  it("hands a task over: it stays the owner's until the teammate accepts", async () => {
    const r = await call(ana, "hand_off_task", { task_id: survey, to_member_id: benM, note: "I have exams that week" });
    expect(r.isError).toBe(false);
    expect(await task(survey)).toMatchObject({ owner_name: "Ana", offered_to_name: "Ben", offer_note: "I have exams that week" });
    expect((await forYou(ben.human, projectId, null)).offers).toEqual([
      { id: survey, title: "Run the survey", state: "accepted", from: "Ana", note: "I have exams that week" },
    ]);
    // Only Ben answers; Cleo can't take it, and Ben can't hand Ana's task on.
    await expect(answerTaskOffer(cleo.human, survey, true)).rejects.toMatchObject({ code: "conflict" });
    await expect(offerTask(ben.human, survey, cleoM)).rejects.toMatchObject({ code: "forbidden" });

    // Ben declines: it stays Ana's.
    await answerTaskOffer(ben.human, survey, false);
    expect(await task(survey)).toMatchObject({ owner_name: "Ana", offered_to: null });

    // Offered again and taken back; then offered and accepted by Ben's agent.
    await offerTask(ana.human, survey, cleoM);
    await offerTask(ana.human, survey, null);
    expect((await task(survey)).offered_to).toBeNull();
    await call(ana, "hand_off_task", { task_id: survey, to_member_id: benM });
    const accepted = await call(ben, "set_task_state", { task_id: survey, state: "accepted" });
    expect(accepted.isError).toBe(false);
    expect(await task(survey)).toMatchObject({ owner_name: "Ben", offered_to: null, state: "accepted" });
    // Now it's Ben's: Ana can't move it any more.
    await expect(setTaskState(ana.human, survey, "done")).rejects.toMatchObject({ code: "forbidden" });
  });

  it("refuses to hand over a finished task, to an outsider, or with a direct update", async () => {
    const t = await createTask(ana.human, projectId, { title: "Old", ownerMemberId: anaM });
    await setTaskState(ana.human, t, "done");
    await expect(offerTask(ana.human, t, benM)).rejects.toMatchObject({ code: "invalid" });
    const live = await createTask(ana.human, projectId, { title: "Live", ownerMemberId: anaM });
    const outsider = (await getProject(eve.human, await createProject(eve.human, "Eve's"))).my_member_id;
    await expect(offerTask(ana.human, live, outsider)).rejects.toMatchObject({ code: "invalid" });
    await expect(withActor(ana.human, (tx) => tx`update tasks set offered_to = ${benM}, offered_by = ${anaM}, offered_at = now() where id = ${live}`))
      .rejects.toMatchObject({ code: "forbidden" });
  });

  it("withdraws a suggestion while nobody has decided it, only by whoever suggested it", async () => {
    const s = await call(ana, "suggest_tasks", { project_id: projectId, tasks: [{ title: "Interview riders", owner_member_id: benM }, { title: "Map" }] });
    const [interview, map] = s.value.task_ids as string[];
    expect((await call(ben, "withdraw_suggestion", { task_id: interview })).value).toMatchObject({ error: "forbidden" });
    await expect(withdrawSuggestion(ben.human, interview)).rejects.toMatchObject({ code: "forbidden" });
    const r = await call(ana, "withdraw_suggestion", { task_id: interview });
    expect(r.value).toMatchObject({ state: "cancelled" });
    expect(await task(interview)).toMatchObject({ state: "cancelled", suggestion: false });
    // Once someone decided it, it's theirs to change.
    const { reviewSuggestedTasks } = await import("@/services/setup");
    await reviewSuggestedTasks(ben.human, projectId, [{ taskId: map, keep: true, title: "Map", description: "", ownerMemberId: benM }]);
    expect((await call(ana, "withdraw_suggestion", { task_id: map })).value).toMatchObject({ error: "conflict" });
  });
});

describe("whole-team questions collect everyone's answer (F2)", () => {
  let q: string;

  it("stays open until every member has answered, showing who has and who hasn't", async () => {
    const r = await call(ben, "request_human", { project_id: projectId, question: "Present on Dec 8 or Dec 9?", options: ["Dec 8", "Dec 9"] });
    q = String(r.value.decision_id);
    await answerDecision(ana.human, q, "Dec 8");
    let d = await decision(q);
    expect(d).toMatchObject({ status: "open", answer: null });
    expect(d.waiting_for.map((w) => w.name).sort()).toEqual(["Ben", "Cleo"]);

    // Ana's agent no longer sees it as waiting for Ana; Cleo's does.
    const forAna = (await call(ana, "whats_new", { project_id: projectId })).value.decisions as { waiting_for_your_person: { id: string }[] };
    expect(forAna.waiting_for_your_person.map((x) => x.id)).not.toContain(q);
    const forCleo = (await call(cleo, "whats_new", { project_id: projectId })).value.decisions as { waiting_for_your_person: { id: string }[] };
    expect(forCleo.waiting_for_your_person.map((x) => x.id)).toContain(q);
    // The asking agent sees the progress.
    const forBen = (await call(ben, "whats_new", { project_id: projectId })).value.decisions as {
      team_requests_in_progress: { id: string; answered: { by: string; answer: string }[]; still_waiting_for: string[] }[];
    };
    expect(forBen.team_requests_in_progress).toEqual([expect.objectContaining({
      id: q, answered: [{ by: "Ana", by_member_id: expect.any(String), answer: "Dec 8" }], still_waiting_for: ["Ben", "Cleo"],
    })]);

    // Changing your answer while it's open is fine.
    await answerDecision(ana.human, q, "Dec 9");
    await answerDecision(ben.human, q, "Dec 9");
    await answerDecision(cleo.human, q, "Dec 8, I work on the 9th");
    d = await decision(q);
    expect(d).toMatchObject({ status: "answered", answer: "Ana: Dec 9; Ben: Dec 9; Cleo: Dec 8, I work on the 9th", answered_by: "Cleo" });
    await expect(answerDecision(ana.human, q, "late")).rejects.toMatchObject({ code: "conflict" });

    const answers = (await call(ben, "whats_new", { project_id: projectId })).value.decisions as {
      answers_to_your_requests: { id: string; team_answers: { by: string }[] }[];
    };
    expect(answers.answers_to_your_requests.find((a) => a.id === q)!.team_answers.map((a) => a.by)).toEqual(["Ana", "Ben", "Cleo"]);
    const caution = { team_reply_note: expect.stringContaining("Replies differ") };
    expect(answers.answers_to_your_requests.find((a) => a.id === q)).toMatchObject(caution);
    for (const full of [false, true]) {
      const project = await call(ana, "get_project", { project_id: projectId, full });
      const closed = (project.value.decisions as { id: string }[]).find((d) => d.id === q);
      expect(closed).toMatchObject(caution);
    }
  });

  it("closes early only for the asker (person or agent) or a project owner", async () => {
    const one = String((await call(ben, "request_human", { project_id: projectId, question: "Use the CTA data?" })).value.decision_id);
    await answerDecision(cleo.human, one, "Yes");
    await expect(closeDecision(cleo.human, one)).rejects.toMatchObject({ code: "forbidden" });
    expect((await call(cleo, "close_request", { decision_id: one })).value).toMatchObject({ error: "forbidden" });
    const closed = await call(ben, "close_request", { decision_id: one });
    expect(closed.value).toMatchObject({ status: "answered", answer: "Cleo: Yes", team_reply_note: expect.stringContaining("Individual replies") });
    expect((await decision(one)).team_reply_note).not.toContain("Replies differ");

    const two = String((await call(ben, "request_human", { project_id: projectId, question: "Add a fourth section?" })).value.decision_id);
    await closeDecision(ana.human, two); // the project owner, with no answers yet: withdrawn
    // It stays under Decided as closed without answers (live check Nov 18), no longer open.
    expect((await getProject(ana.human, projectId)).decisions.find((d) => d.id === two)).toMatchObject({ status: "withdrawn" });
  });

  it("keeps a question for one person as before: their answer closes it", async () => {
    const one = String((await call(ben, "request_human", { project_id: projectId, question: "Can you take the intro?", for_member_id: anaM })).value.decision_id);
    await expect(answerDecision(cleo.human, one, "I will")).rejects.toMatchObject({ code: "forbidden" });
    // Run 5 F3: the asker or the person it's for may withdraw it; nobody else.
    await expect(closeDecision(cleo.human, one)).rejects.toMatchObject({ code: "forbidden" });
    await answerDecision(ana.human, one, "Yes");
    expect(await decision(one)).toMatchObject({ status: "answered", answer: "Yes", answered_by: "Ana", answers: [] });
    expect((await decision(one)).team_reply_note).toBeUndefined();
  });
});

describe("the page's plan save checks the version (live test 2)", () => {
  it("refuses a save over a version someone saved meanwhile", async () => {
    const { plan } = await getProject(ana.human, projectId);
    await savePlan(ben.human, projectId, "## Goal\nBen's version", "Ben's change", plan.version);
    await expect(savePlan(ana.human, projectId, "## Goal\nAna's stale edit", "Ana's change", plan.version))
      .rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("while you were editing") });
    expect((await getProject(ana.human, projectId)).plan.body_md).toBe("## Goal\nBen's version");
    await expect(savePlan(ben.agent, projectId, "x", "agent", plan.version + 1)).rejects.toMatchObject({ code: "forbidden" });
  });
});

describe("a read-only agent is told so (live test 8)", () => {
  it("hears Read-only and where its person changes it, from every refusing function", async () => {
    const t = await createTask(cleo.human, projectId, { title: "Cleo's", ownerMemberId: cleoM });
    await saveAgentProfile(cleo.human, { name: "Cleo's agent", about: "", mode: "read_only" });
    const { plan } = await getProject(cleo.human, projectId);
    const refusals = await Promise.all([
      call(cleo, "set_task_state", { task_id: t, state: "in_progress" }),
      call(cleo, "set_task_due_date", { task_id: t, due: daysFromNow(10), time_zone: "UTC" }),
      call(cleo, "hand_off_task", { task_id: t, to_member_id: anaM }),
      call(cleo, "request_human", { project_id: projectId, question: "x?" }),
      call(cleo, "update_plan", { project_id: projectId, based_on_version: plan.version, body_md: "## x", change_summary: "x" }),
    ]);
    for (const r of refusals) {
      expect(r.value).toMatchObject({ error: "forbidden", message: expect.stringContaining("Read-only") });
      expect(String(r.value.message)).toContain("/agents/me");
    }
    // The database says it too, not only the code in front of it.
    await expect(withActor(cleo.agent, (tx) => tx`select set_own_task_state(${t}, 'done')`))
      .rejects.toMatchObject({ message: expect.stringContaining("Read-only") });
    await saveAgentProfile(cleo.human, { name: "Cleo's agent", about: "", mode: "active" });
  });
});
