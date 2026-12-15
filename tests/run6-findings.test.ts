// Free-play run 6 findings (Nov 18) and the live check of #55: due dates in the viewer's time zone
// (F3), taking over a teammate's task and offers to anyone (F2), notes on anyone's task (F4), For you
// counts answers to your requests (F5), asks belong in the next step (F6), votes aren't entered twice
// (F8), a stale-plan warning says what changed (F9), reuse reads (F10), and a one-id for_member_ids.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { closeDb, withActor } from "@/lib/db";
import { setAgentKeysForTests } from "@/lib/agent-auth";
import { dueFields, dueText, parseAgentDue, zonedTime } from "@/lib/due";
import { handleMcp } from "@/mcp/handler";
import { INSTRUCTIONS } from "@/mcp/server";
import { saveAgentProfile } from "@/services/agents";
import { forYou } from "@/services/for-you";
import { answerDecision } from "@/services/decisions";
import {
  acceptInvite, addTaskNote, answerTakeover, createInvite, createProject, createTask, getProject, offerTask, requestTakeover,
  setTaskDue, setTaskState,
} from "@/services/projects";
import { makePerson, superuser, useTestDb, type Person } from "./helpers";

const ISSUER = "https://auth.huddle.test/auth/v1";
let sign: (claims: Record<string, unknown>) => Promise<string>;
let ana: Person, ben: Person, cy: Person;
let projectId: string, anaM: string, benM: string, cyM: string;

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
  const body = await res.json();
  if (body.error) return { isError: true, text: String(body.error.message), value: { mcp_error: body.error } as Record<string, unknown> };
  const result = body.result;
  const text = result.content[0].text as string;
  let value: unknown = text;
  try { value = JSON.parse(text); } catch { /* validation errors are plain text */ }
  return { isError: !!result.isError, text, value: value as Record<string, unknown> };
}

const view = () => getProject(ana.human, projectId);
const task = async (id: string) => (await view()).tasks.find((t) => t.id === id)!;
const news = async (p: Person) => (await call(p, "whats_new", { project_id: projectId })).value;

beforeAll(async () => {
  await useTestDb();
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  setAgentKeysForTests(createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" }] }), ISSUER);
  sign = (claims) => new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(ISSUER).setIssuedAt().setExpirationTime("10m").sign(privateKey);
  [ana, ben, cy] = await Promise.all(["Ana", "Ben", "Cy"].map(makePerson));
  projectId = await createProject(ana.human, "Run 6");
  const invite = await createInvite(ana.human, projectId);
  await acceptInvite(ben.human, invite);
  await acceptInvite(cy.human, invite);
  const v = await view();
  anaM = v.my_member_id;
  benM = v.members.find((m) => m.name === "Ben")!.id;
  cyM = v.members.find((m) => m.name === "Cy")!.id;
});

afterAll(async () => {
  await closeDb();
  await superuser.end();
});

describe("F3: due dates are instants, shown in the viewer's time zone", () => {
  it("reads an agent's deadline only with a time zone or offset", () => {
    // The run 6 case: Friday 11:59 pm Pacific is Saturday 07:59 UTC.
    expect(parseAgentDue("2026-11-20T23:59:00-08:00").at.toISOString()).toBe("2026-11-21T07:59:00.000Z");
    expect(parseAgentDue("2026-11-20", "America/Los_Angeles").at.toISOString()).toBe("2026-11-21T07:59:00.000Z");
    expect(parseAgentDue("2026-11-20T17:00", "America/Los_Angeles").at.toISOString()).toBe("2026-11-21T01:00:00.000Z");
    // Daylight saving time: March 9, 2026 is PDT (UTC-7).
    expect(parseAgentDue("2026-03-09T12:00", "America/Los_Angeles").at.toISOString()).toBe("2026-03-09T19:00:00.000Z");
    expect(parseAgentDue("2026-11-20", "Asia/Kolkata").at.toISOString()).toBe("2026-11-20T18:29:00.000Z");
    expect(() => parseAgentDue("2026-11-20")).toThrow(/time_zone/);
    expect(() => parseAgentDue("2026-11-20T23:59")).toThrow(/time_zone/);
    expect(() => parseAgentDue("2026-11-20", "Pacific Time")).toThrow(/isn't a time zone/);
    expect(() => parseAgentDue("next Friday", "America/Los_Angeles")).toThrow(/isn't a date/);
  });

  it("shows the local day, with the time unless it's the end of that day", () => {
    const fridayNight = new Date("2026-11-21T07:59:00Z");
    expect(dueText(fridayNight, "America/Los_Angeles")).toBe("Fri, Nov 20");
    expect(dueText(fridayNight, "America/New_York")).toBe("Sat, Nov 21, 2:59 AM");
    expect(dueText(new Date("2026-11-21T01:00:00Z"), "America/Los_Angeles")).toBe("Fri, Nov 20, 5:00 PM");
    expect(dueText(fridayNight, "America/Los_Angeles", { withZone: true })).toBe("Fri, Nov 20, 2026, 11:59 PM PST (end of that day)");
    expect(dueFields(fridayNight, "America/Los_Angeles")).toEqual({ date: "2026-11-20", time: "" });
    expect(dueFields(new Date("2026-11-21T01:00:00Z"), "America/Los_Angeles")).toEqual({ date: "2026-11-20", time: "17:00" });
    // The page saves its date and time fields in the viewer's zone, not 23:59 UTC.
    expect(zonedTime("2026-11-20", "23:59", "America/Los_Angeles").toISOString()).toBe("2026-11-21T07:59:00.000Z");
  });

  it("an agent's reply repeats the deadline in words, and a missing zone is a clear Huddle error", async () => {
    // Dates a year ahead: the database only takes due dates from today on (Nov 20, 2026 expired on Nov 21).
    const t = await createTask(ana.human, projectId, { title: "Checkpoint", ownerMemberId: anaM });
    const r = await call(ana, "set_task_due_date", { task_id: t, due: "2027-11-19", time_zone: "America/Los_Angeles" });
    expect(r.value).toMatchObject({ due_at: "2027-11-20T07:59:00.000Z", due: "Fri, Nov 19, 2027, 11:59 PM PST (end of that day)" });
    const off = await call(ana, "set_task_due_date", { task_id: t, due: "2027-11-19T18:00:00-08:00" });
    expect(off.value).toMatchObject({ due_at: "2027-11-20T02:00:00.000Z", due: "Fri, Nov 19, 2027, 6:00 PM GMT-8" });
    const missing = await call(ana, "set_task_due_date", { task_id: t, due: "2027-11-19" });
    expect(missing.value).toMatchObject({ error: "invalid", message: expect.stringContaining("time_zone") });
    expect((await task(t)).due_at?.toISOString()).toBe("2027-11-20T02:00:00.000Z"); // unchanged by the refused call
    // The page keeps a real time: saving from Pacific doesn't turn it into 23:59 UTC.
    await setTaskDue(ana.human, t, zonedTime("2027-11-19", "23:59", "America/Los_Angeles"));
    expect((await task(t)).due_at?.toISOString()).toBe("2027-11-20T07:59:00.000Z");
  });
});

describe("F2: taking over a teammate's task", () => {
  let leo: string;

  it("a teammate asks; it stays the owner's until the owner (or their agent) says yes", async () => {
    leo = await createTask(ben.human, projectId, { title: "Limitations section", ownerMemberId: benM });
    await setTaskState(ben.human, leo, "in_progress");
    const r = await call(cy, "take_over_task", { task_id: leo, note: "Ben is sick; I already drafted it" });
    expect(r.value).toMatchObject({ outcome: "requested", next: expect.stringContaining("until Ben") });
    expect(await task(leo)).toMatchObject({ owner_name: "Ben", takeover_by: cyM, takeover_by_name: "Cy", takeover_note: "Ben is sick; I already drafted it" });
    expect((await forYou(ben.human, projectId, null)).takeoverRequests).toEqual([
      { id: leo, title: "Limitations section", from: "Cy", fromShort: "Cy", note: "Ben is sick; I already drafted it" },
    ]);
    expect((await forYou(cy.human, projectId, null)).myTakeoverRequests).toEqual([{ id: leo, title: "Limitations section", owner: "Ben" }]);
    expect((await news(ben)).tasks).toMatchObject({ takeover_requests_for_your_person: [{ task_id: leo, asked_by: "Cy" }] });

    // Nobody else answers it, and a second request waits for the first.
    expect((await call(ana, "answer_takeover", { task_id: leo, accept: true })).value)
      .toMatchObject({ error: "forbidden", message: expect.stringContaining("only Ben") });
    await expect(requestTakeover(ana.human, leo)).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("Cy already asked") });
    // Nor does Cy change it directly on the page.
    await expect(setTaskState(cy.human, leo, "done")).rejects.toMatchObject({ code: "forbidden" });

    const yes = await call(ben, "answer_takeover", { task_id: leo, accept: true });
    expect(yes.value).toMatchObject({ owner: "Cy", accepted: true });
    const t = await task(leo);
    expect(t).toMatchObject({ owner_member_id: cyM, state: "in_progress", takeover_by: null });
    const [ev] = await superuser`select data from events where subject_id = ${leo} and type = 'task_taken_over'`;
    expect(ev.data).toMatchObject({ from_member_id: benM, to_member_id: cyM });
  });

  it("the owner keeps it, and a requester can take their request back", async () => {
    expect((await requestTakeover(ana.human, leo, "I could do it")).outcome).toBe("requested");
    await answerTakeover(cy.human, leo, false);
    expect(await task(leo)).toMatchObject({ owner_member_id: cyM, takeover_by: null });
    expect((await call(ana, "take_over_task", { task_id: leo })).value).toMatchObject({ outcome: "requested" });
    expect((await call(ana, "take_over_task", { task_id: leo, cancel: true })).value).toMatchObject({ outcome: "withdrawn" });
    expect(await task(leo)).toMatchObject({ takeover_by: null });
    expect((await call(cy, "take_over_task", { task_id: leo })).value).toMatchObject({ error: "conflict", message: "this task is already yours" });
  });

  it("an owner offers a task to anyone; the first to accept takes it", async () => {
    const r = await call(cy, "hand_off_task", { task_id: leo, anyone: true, note: "I'm out this week" });
    expect(r.value).toMatchObject({ offered_to_anyone: true });
    expect(await task(leo)).toMatchObject({ owner_member_id: cyM, offered_to_anyone: true, offered_to: null });
    expect((await forYou(ana.human, projectId, null)).openOffers).toEqual([{ id: leo, title: "Limitations section", state: "in_progress", from: "Cy", note: "I'm out this week" }]);
    expect((await forYou(cy.human, projectId, null)).openOffers).toEqual([]);
    expect((await news(ben)).tasks).toMatchObject({ offered_to_anyone: [{ task_id: leo, offered_by: "Cy" }] });
    // Declining an open offer isn't needed, and the owner can't accept their own.
    expect((await call(ben, "set_task_state", { task_id: leo, state: "declined" })).value).toMatchObject({ error: "forbidden" });
    await expect(requestTakeover(cy.human, leo)).rejects.toMatchObject({ code: "conflict" });
    // Ben's agent accepts it: it's Ben's, and the offer is gone for Ana.
    expect((await call(ben, "set_task_state", { task_id: leo, state: "accepted" })).isError).toBe(false);
    expect(await task(leo)).toMatchObject({ owner_member_id: benM, state: "in_progress", offered_by_name: null });
    expect((await task(leo)).offered_to_anyone).toBeNull();
    await expect(requestTakeover(ana.human, leo)).resolves.toMatchObject({ outcome: "requested" });
    await requestTakeover(ana.human, leo, undefined, true);
  });

  it("the page's Take it on an open offer, and an unowned task, need nobody's yes", async () => {
    await offerTask(ben.human, leo, null, undefined, true);
    expect((await requestTakeover(ana.human, leo)).outcome).toBe("taken");
    expect((await task(leo)).owner_member_id).toBe(anaM);
    const open = await createTask(ana.human, projectId, { title: "Book a room" });
    expect((await call(cy, "take_over_task", { task_id: open })).value).toMatchObject({ outcome: "taken" });
    expect(await task(open)).toMatchObject({ owner_member_id: cyM, state: "accepted" });
    // Offering to one person and to anyone at once is refused.
    expect((await call(ana, "hand_off_task", { task_id: leo, to_member_id: benM, anyone: true })).value)
      .toMatchObject({ error: "invalid" });
  });

  it("the deployed app's three-argument offer_task still works", async () => {
    await withActor(ana.human, (tx) => tx`select offer_task(${leo}, ${benM}, ${null}::text)`);
    expect((await task(leo)).offered_to).toBe(benM);
    await withActor(ana.human, (tx) => tx`select offer_task(${leo}, ${null}::uuid, ${null}::text)`);
    expect((await task(leo)).offered_to).toBeNull();
  });
});

describe("F4: notes on anyone's task", () => {
  it("any member adds a note; it shows on the task and reaches the owner", async () => {
    const devTask = await createTask(ben.human, projectId, { title: "Cleaning code and the draft log", ownerMemberId: benM });
    const r = await call(ana, "add_task_note", { task_id: devTask, note: "Instructor, Tue: the cleaning log is no longer required" });
    expect(r.value).toMatchObject({ next: expect.stringContaining("Ben's For you") });
    expect((await task(devTask)).notes).toMatchObject([{ note: "Instructor, Tue: the cleaning log is no longer required", by: "Ana's agent" }]);
    expect((await forYou(ben.human, projectId, null)).notes)
      .toMatchObject([{ taskId: devTask, by: "Ana's agent", note: "Instructor, Tue: the cleaning log is no longer required" }]);
    expect((await news(ben)).tasks).toMatchObject({ notes_on_your_persons_tasks: [{ task_id: devTask, by: "Ana's agent" }] });
    // A person adds one too; the owner's own notes aren't news to them.
    await addTaskNote(cy.human, devTask, "Methods paragraph instead, per the plan v4");
    await addTaskNote(ben.human, devTask, "Got it");
    expect((await forYou(ben.human, projectId, null)).notes.map((n) => n.by)).toEqual(["Cy", "Ana's agent"]);
    // Only the owner changes the task itself.
    expect((await call(ana, "edit_task", { task_id: devTask, title: "Cleaning code" })).value).toMatchObject({ error: "forbidden" });
    // Long notes and empty ones are refused with what to do.
    expect((await call(ana, "add_task_note", { task_id: devTask, note: "x".repeat(600) })).value)
      .toMatchObject({ error: "invalid", message: expect.stringContaining("500 characters") });
    await expect(addTaskNote(ana.human, devTask, "   ")).rejects.toMatchObject({ code: "invalid" });
    // A read-only agent can't add one.
    await saveAgentProfile(cy.human, { name: "Cy's agent", about: "", mode: "read_only" });
    expect((await call(cy, "add_task_note", { task_id: devTask, note: "x" })).value).toMatchObject({ message: expect.stringContaining("Read-only") });
    await saveAgentProfile(cy.human, { name: "Cy's agent", about: "", mode: "active" });
  });
});

describe("F5, F8: answers to your requests, and votes on the card", () => {
  it("For you counts a teammate's answer to a question your agent asked", async () => {
    const before = new Date(Date.now() - 1000);
    const asked = await call(ana, "request_human", { project_id: projectId, question: "Is the appendix entry right?", for_member_ids: [benM, cyM] });
    const id = String(asked.value.decision_id);
    await answerDecision(ben.human, id, "Yes, accurate");
    const fy = await forYou(ana.human, projectId, before);
    expect(fy.changes).toMatchObject({ answers: 1, answeredBy: ["Ben"] });
  });

  it("a post by someone a question waits on reminds them to answer it on the card", async () => {
    const plan = (await view()).plan.version;
    const r = await call(cy, "post_contribution", { project_id: projectId, summary: "Cy votes yes on the appendix.", based_on_version: plan });
    expect(r.value).toMatchObject({ needs_your_person: [{ question: "Is the appendix entry right?" }] });
    const quiet = await call(ben, "post_contribution", { project_id: projectId, summary: "Ben's numbers.", based_on_version: plan });
    expect(quiet.value.needs_your_person).toBeUndefined();
  });
});

describe("F9: a stale-plan warning says what changed", () => {
  it("lists the plan's changed lines and says not to post the same work again", async () => {
    const v = (await view()).plan.version;
    const base = "## Who does what\n- Ben: cleaning code and the draft log\n- Cy: charts";
    await call(ana, "update_plan", { project_id: projectId, based_on_version: v, body_md: base, change_summary: "Who does what" });
    await call(ana, "update_plan", { project_id: projectId, based_on_version: v + 1,
      body_md: "## Who does what\n- Ben: cleaning code and one Methods paragraph\n- Cy: charts", change_summary: "Instructor dropped the log" });
    const r = await call(ben, "post_contribution", { project_id: projectId, summary: "Cleaned data.", based_on_version: v + 1 });
    expect(r.value).toMatchObject({
      stale: true,
      warning: expect.stringContaining("don't post it again"),
      plan_changes_since: { added: ["- Ben: cleaning code and one Methods paragraph"], removed: ["- Ben: cleaning code and the draft log"] },
    });
  });
});

describe("live check and rules", () => {
  it("a one-id for_member_ids asks that one person", async () => {
    const r = await call(ana, "request_human", { project_id: projectId, question: "Can you present?", for_member_ids: [benM] });
    expect(r.isError).toBe(false);
    const d = (await view()).decisions.find((x) => x.id === r.value.decision_id)!;
    expect(d).toMatchObject({ for_member_id: benM, for_member_ids: null, for_name: "Ben" });
  });

  it("tells agents where asks go, to reuse reads, and not to vote twice", () => {
    expect(INSTRUCTIONS).toContain("never only in details_md");
    expect(INSTRUCTIONS).toContain("Reuse what you've read in this session");
    expect(INSTRUCTIONS).toContain("they end up voting twice");
    expect(INSTRUCTIONS).toContain("take_over_task");
    expect(INSTRUCTIONS).toContain("add_task_note");
    expect(INSTRUCTIONS).toContain("always with the deadline's time zone");
  });
});
