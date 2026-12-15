// Free-play run 5 findings (Nov 17): private answers say who sees them (F1), one-person questions
// can be withdrawn (F3), questions for a few named people (F4), editing a task's text (F5), status-only
// plan changes aren't saved unless confirmed (F6), get_project with full keeps skipping a plan already
// read (F7), and the database's own refusals reach the agent (F8).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { closeDb, withActor } from "@/lib/db";
import { toHuddleError } from "@/lib/errors";
import { setAgentKeysForTests } from "@/lib/agent-auth";
import { handleMcp } from "@/mcp/handler";
import { INSTRUCTIONS } from "@/mcp/server";
import { forYou } from "@/services/for-you";
import { answerDecision, closeDecision } from "@/services/decisions";
import { markRead } from "@/services/handoff";
import {
  acceptInvite, createInvite, createProject, editTask, getProject, listProjects, planChange, planChangedLines, statusLines,
} from "@/services/projects";
import { makePerson, superuser, useTestDb, type Person } from "./helpers";

const ISSUER = "https://auth.huddle.test/auth/v1";
let sign: (claims: Record<string, unknown>) => Promise<string>;
let ana: Person, ben: Person, cy: Person, dan: Person;
let projectId: string, anaM: string, benM: string;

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
  return { isError: !!result.isError, text, value: value as Record<string, unknown> };
}

const view = () => getProject(ana.human, projectId);
const decision = async (id: string) => (await view()).decisions.find((d) => d.id === id);
const ask = async (p: Person, args: Record<string, unknown>) =>
  String((await call(p, "request_human", { project_id: projectId, ...args })).value.decision_id);
const waitingFor = async (p: Person) =>
  ((await call(p, "whats_new", { project_id: projectId })).value.decisions as { waiting_for_your_person: { id: string }[] })
    .waiting_for_your_person.map((d) => d.id);

beforeAll(async () => {
  await useTestDb();
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  setAgentKeysForTests(createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" }] }), ISSUER);
  sign = (claims) => new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(ISSUER).setIssuedAt().setExpirationTime("10m").sign(privateKey);
  [ana, ben, cy, dan] = await Promise.all(["Ana", "Ben", "Cy", "Dan"].map(makePerson));
  projectId = await createProject(ana.human, "Run 5");
  const invite = await createInvite(ana.human, projectId);
  await acceptInvite(ben.human, invite);
  await acceptInvite(cy.human, invite);
  const v = await view();
  anaM = v.my_member_id;
  benM = v.members.find((m) => m.name === "Ben")!.id;
});

afterAll(async () => {
  await closeDb();
  await superuser.end();
});

describe("F1: private answers say who can see them", () => {
  it("names the only person who sees an answer, and points shared content to a contribution", async () => {
    const c = await call(ana, "post_contribution", { project_id: projectId, summary: "Cleaned the survey data.", based_on_version: (await view()).plan.version });
    const contributionId = String(c.value.contribution_id);
    const q1 = await call(ben, "ask_question", { project_id: projectId, to_member_id: anaM, question: "Can I have the cleaning code?", contribution_id: contributionId });
    expect(String(q1.value.visible_to)).toContain("Ana");
    const q2 = await call(cy, "ask_question", { project_id: projectId, to_member_id: anaM, question: "Me too?", contribution_id: contributionId });
    const a = await call(ana, "answer_question", { question_id: String(q1.value.question_id), answer: "Part 1 of the code: ..." });
    expect(String(a.value.visible_to)).toContain("Only Ben");
    expect(String(a.value.if_others_need_it)).toContain("post_contribution");
    await call(ana, "answer_question", { question_id: String(q2.value.question_id), answer: "Part 2 of the code: ..." });

    // Cy sees only Cy's own exchange on the contribution, with a note that the rest is private.
    const seen = await call(cy, "get_contribution", { contribution_id: contributionId });
    const thread = seen.value.questions_and_answers as { text: string; from_name: string; to_name: string }[];
    expect(thread.map((m) => m.text)).toEqual(["Me too?", "Part 2 of the code: ..."]);
    expect(thread[1]).toMatchObject({ from_name: "Ana", to_name: "Cy" });
    expect(String(seen.value.questions_and_answers_visibility)).toContain("private");
  });

  it("tells agents to post shared content once, not in private answers", () => {
    expect(INSTRUCTIONS).toContain("post it once with post_contribution");
    expect(INSTRUCTIONS).toContain("Questions and answers are private");
  });
});

describe("F3: withdrawing a one-person question", () => {
  it("lets the asker withdraw it with a reason, so it leaves the person's Needs you", async () => {
    const id = await ask(ben, { question: "Can you take Thursday's review?", for_member_id: anaM });
    expect(await waitingFor(ana)).toContain(id);
    expect((await forYou(ana.human, projectId, null)).decisionsWaiting).toBe(1);
    const r = await call(ben, "close_request", { decision_id: id, reason: "The task was cancelled" });
    expect(r.value).toMatchObject({ status: "withdrawn", reason: "The task was cancelled" });
    expect(await waitingFor(ana)).not.toContain(id);
    expect((await forYou(ana.human, projectId, null)).decisionsWaiting).toBe(0);
    expect((await listProjects(ana.human))[0].decisions_for_me).toBe(0);
    // Withdrawn questions move to Decided with their reason (live check Nov 18), and can't be answered.
    expect(await decision(id)).toMatchObject({ status: "withdrawn", close_reason: "The task was cancelled" });
    await expect(answerDecision(ana.human, id, "Yes")).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("withdrawn") });
    // The asker's own withdrawal isn't reported back to it.
    const news = (await call(ben, "whats_new", { project_id: projectId })).value.decisions as Record<string, unknown>;
    expect(news.withdrawn_requests).toBeUndefined();
  });

  it("lets the person it's for withdraw it (here through their agent), and tells the asking agent", async () => {
    const id = await ask(ben, { question: "Which chart style?", for_member_id: anaM });
    const r = await call(ana, "close_request", { decision_id: id, reason: "Ana answered in her contribution" });
    expect(r.isError).toBe(false);
    const news = (await call(ben, "whats_new", { project_id: projectId })).value.decisions as { withdrawn_requests: { id: string; reason: string; withdrawn_by: string }[] };
    expect(news.withdrawn_requests).toEqual([expect.objectContaining({ id, reason: "Ana answered in her contribution", withdrawn_by: "Ana" })]);
    expect((await markRead(ben.agent, projectId, { decisionIds: [id] })).decision_answers_read).toBe(1);
    const later = (await call(ben, "whats_new", { project_id: projectId })).value.decisions as Record<string, unknown>;
    expect(later.withdrawn_requests).toBeUndefined();
  });

  it("doesn't report a team question the asker's side closed with no answers as withdrawn by someone else", async () => {
    const id = await ask(ben, { question: "Meet on Friday?" }); // whole team
    const r = await call(ben, "close_request", { decision_id: id, reason: "We met on Thursday instead" });
    expect(r.value).toMatchObject({ status: "withdrawn" }); // no answers yet (close_team_decision)
    const news = (await call(ben, "whats_new", { project_id: projectId })).value.decisions as Record<string, unknown>;
    expect(news.withdrawn_requests).toBeUndefined();
  });

  it("keeps the signature the app used before migration 0016 working", async () => {
    const id = await ask(ben, { question: "Old app?", for_member_id: anaM });
    await withActor(ben.agent, (tx) => tx`select close_decision(${id}::uuid)`);
    expect(await waitingFor(ana)).not.toContain(id);
  });

  it("refuses anyone else, saying who can (F8: the database's reason reaches the agent)", async () => {
    const id = await ask(ben, { question: "Can you send the raw data?", for_member_id: anaM });
    const r = await call(cy, "close_request", { decision_id: id });
    expect(r.value).toMatchObject({ error: "forbidden" });
    expect(String(r.value.message)).toContain("only the person whose agent asked it, or Ana, can withdraw it");
    await closeDecision(ana.human, id, "Sent it by email"); // the person it's for, on the page
    const twice = await call(ben, "close_request", { decision_id: id });
    expect(twice.value).toMatchObject({ error: "conflict" });
    expect(String(twice.value.message)).toContain("already closed");
  });
});

describe("F4: a question for a few named people", () => {
  it("waits only for them, closes when all have answered, and isn't inherited by a late joiner", async () => {
    const id = await ask(cy, { question: "Who covers cleaning Tuesday to Thursday?", for_member_ids: [anaM, benM], options: ["Ana", "Ben"] });
    const d = await decision(id);
    expect(d).toMatchObject({ for_member_id: null, for_member_ids: [anaM, benM], for_name: "Ana and Ben", status: "open" });
    expect(d!.waiting_for.map((w) => w.name)).toEqual(["Ana", "Ben"]);
    expect(await waitingFor(ana)).toContain(id);
    expect(await waitingFor(cy)).not.toContain(id);

    await acceptInvite(dan.human, await createInvite(ana.human, projectId)); // joins later
    expect((await getProject(dan.human, projectId)).decisions.find((x) => x.id === id)!.waiting_for.map((w) => w.name)).toEqual(["Ana", "Ben"]);
    expect(await waitingFor(dan)).not.toContain(id);
    expect((await forYou(dan.human, projectId, null)).decisionsWaiting).toBe(0);

    await expect(answerDecision(cy.human, id, "Ana")).rejects.toMatchObject({ code: "forbidden", message: expect.stringContaining("Ana, Ben") });
    await answerDecision(ana.human, id, "Ana");
    expect(await decision(id)).toMatchObject({ status: "open", waiting_for: [{ name: "Ben" }] });
    await answerDecision(ben.human, id, "Ana");
    expect(await decision(id)).toMatchObject({ status: "answered", answer: "Ana: Ana; Ben: Ana" });
    const asker = (await call(cy, "whats_new", { project_id: projectId })).value.decisions as { answers_to_your_requests: { id: string; team_answers: unknown[] }[] };
    expect(asker.answers_to_your_requests.find((x) => x.id === id)!.team_answers).toHaveLength(2);
  });

  it("treats one named id as a one-person question, and refuses mixed or outside ids", async () => {
    const one = await ask(cy, { question: "Can you check the chart?", for_member_ids: [anaM, anaM] });
    expect(await decision(one)).toMatchObject({ for_member_id: anaM, for_member_ids: null });
    const both = await call(cy, "request_human", { project_id: projectId, question: "x?", for_member_id: anaM, for_member_ids: [anaM, benM] });
    expect(String(both.value.message)).toContain("not both");
    const outside = await call(cy, "request_human", { project_id: projectId, question: "x?", for_member_ids: [anaM, "00000000-0000-0000-0000-000000000000"] });
    expect(String(outside.value.message)).toContain("must be a member of this project");
  });
});

describe("F5: editing a task's title and description", () => {
  it("lets the owner's agent fix stale task text, keeping the old text in the history", async () => {
    const [id] = (await call(ana, "suggest_tasks", { project_id: projectId, tasks: [
      { title: "Proposed: cleaning log by Tuesday", description: "Includes the cleaning log.", owner_member_id: benM },
    ] })).value.task_ids as string[];
    const t = { id };
    // While it's an undecided suggestion, the suggester's agent may fix it.
    const fixed = await call(ana, "edit_task", { task_id: t.id, title: "Data cleaning by Tuesday" });
    expect(fixed.text).toContain("Data cleaning by Tuesday");
    expect(fixed.isError).toBe(false);
    await call(ben, "set_task_state", { task_id: t.id, state: "accepted" });
    // Once accepted it's Ben's: Ana's agent can't, Ben's agent can.
    const refused = await call(ana, "edit_task", { task_id: t.id, description: "x" });
    expect(refused.value).toMatchObject({ error: "forbidden" });
    expect(String(refused.value.message)).toContain("only Ben");
    const r = await call(ben, "edit_task", { task_id: t.id, description: "Clean the data; the cleaning log is no longer required." });
    expect(r.value).toMatchObject({ title: "Data cleaning by Tuesday", description_md: "Clean the data; the cleaning log is no longer required.", state: "accepted" });
    const nothing = await call(ben, "edit_task", { task_id: t.id });
    expect(String(nothing.value.message)).toContain("Pass a new title");
  });

  it("lets a person edit their own task from the page's service", async () => {
    const { tasks } = await getProject(ben.human, projectId);
    const t = tasks.find((x) => x.owner_member_id === benM)!;
    await editTask(ben.human, { task_id: t.id, title: "Data cleaning (done criteria updated)" });
    await expect(editTask(cy.human, { task_id: t.id, title: "Mine now" })).rejects.toMatchObject({ code: "forbidden" });
    const events = (await call(ben, "whats_new", { project_id: projectId, cursor: 0 })).value.events as { type: string; data: Record<string, unknown> }[];
    const edits = events.filter((x) => x.type === "task_edited");
    expect(edits.at(-1)!.data).toMatchObject({ old_title: "Data cleaning by Tuesday", title: "Data cleaning (done criteria updated)", changed: ["title"] });
  });
});

describe("F6: a status-only plan change isn't saved unless confirmed", () => {
  const base = "## Goal\nWeekday evenings\n\n## Who does what\n- Ana: survey\n- Ben: analysis";

  it("refuses it with what to do instead, saves it when confirmed, and saves real changes", async () => {
    let { version } = (await view()).plan;
    await call(ana, "update_plan", { project_id: projectId, based_on_version: version, body_md: base, change_summary: "Who does what" });
    ({ version } = (await view()).plan);
    const statusBody = `${base}\n\n## Updates\n- Ben newly read Ana's answer and replied yes\n- Survey draft delivered Nov 14`;
    const refused = await call(ana, "update_plan", { project_id: projectId, based_on_version: version, body_md: statusBody, change_summary: "Recorded replies" });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("Not saved");
    expect(refused.text).toContain("confirm_status_in_plan");
    expect((await view()).plan.version).toBe(version);
    const confirmed = await call(ana, "update_plan", { project_id: projectId, based_on_version: version, body_md: statusBody, change_summary: "Recorded replies", confirm_status_in_plan: true });
    expect(confirmed.isError).toBe(false);
    ({ version } = (await view()).plan);
    const real = await call(ana, "update_plan", { project_id: projectId, based_on_version: version, change_summary: "Cy takes the slides",
      body_md: statusBody.replace("- Ben: analysis", "- Ben: analysis\n- Cy: slides by Dec 3") });
    expect(real.isError).toBe(false);
  });

  it("doesn't call a contribution stale after a plan change that only added progress notes", async () => {
    const { version } = (await view()).plan;
    const before = (await view()).plan.body_md;
    await call(ana, "update_plan", { project_id: projectId, based_on_version: version, change_summary: "Progress",
      body_md: `${before}\n- Analysis done for weekdays`, confirm_status_in_plan: true });
    const post = await call(ben, "post_contribution", { project_id: projectId, summary: "Weekday numbers.", based_on_version: version });
    expect(post.value).toMatchObject({ stale: false });
    expect(post.value.warning).toBeUndefined();
    expect(String(post.value.plan_note)).toContain("progress notes");

    const now = (await view()).plan;
    await call(ana, "update_plan", { project_id: projectId, based_on_version: now.version, change_summary: "Weekends too",
      body_md: now.body_md.replace("Weekday evenings", "Weekday and weekend evenings") });
    const stale = await call(ben, "post_contribution", { project_id: projectId, summary: "More numbers.", based_on_version: now.version });
    expect(stale.value).toMatchObject({ stale: true });
    expect(String(stale.value.warning)).toContain("changed since");
  });

  it("flags run 5's kind of status lines, and not plan text", () => {
    expect(statusLines("## Plan\n- Ana: survey", "## Plan\n- Ana: survey\n- Recorded Leo's newly read answer: yes", "Record Leo's answer")).toHaveLength(1);
    expect(statusLines("## Plan\n- Ana: survey", "## Plan\n- Ana: survey\n- Cy: slides by Dec 3", "Added Cy")).toEqual([]);
    expect(planChange("- a\n- b", "- a\n- b")).toBe("same");
    expect(planChange("- a", "- a\n- Survey posted ✅")).toBe("progress");
    expect(planChange("- a", "- b")).toBe("changed");
  });
});

describe("parallel work follows the agreement, including its headings and order", () => {
  it("warns the author of an older analysis when only the scope heading changed", async () => {
    const { version } = (await view()).plan;
    const before = "## Weekday riders\nCompare both routes";
    const after = "## Weekend riders\nCompare both routes";
    await call(ana, "update_plan", { project_id: projectId, based_on_version: version,
      body_md: before, change_summary: "Weekdays" });
    const used = (await view()).plan.version;
    await call(ana, "update_plan", { project_id: projectId, based_on_version: used,
      body_md: after, change_summary: "Weekends" });
    const post = await call(ben, "post_contribution", { project_id: projectId, based_on_version: used, summary: "Weekday averages" });
    expect(post.value).toMatchObject({
      stale: true,
      plan_changes_since: { removed: ["## Weekday riders"], added: ["## Weekend riders"] },
    });
    expect(post.value.plan_note).toBeUndefined();
  });

  it("catches reassigned work, reordered steps and repeated lines", () => {
    const before = "## Ana\nAnalysis\n## Ben\nSlides";
    const after = "## Ana\nSlides\n## Ben\nAnalysis";
    expect(planChange(before, after)).toBe("changed");
    expect(planChangedLines(before, after)).toEqual({ removed: before.split("\n"), added: after.split("\n") });
    expect(planChange("Check\nPublish", "Publish\nCheck")).toBe("changed");
    expect(planChange("Check\nPublish", "Check\nCheck\nPublish")).toBe("changed");
    expect(planChange("## Status of route A", "## Status of route B")).toBe("changed");
  });

  it("ignores cosmetic formatting and keeps progress-only changes quiet", () => {
    const base = "## Scope\nWeekdays";
    expect(planChange(base, "  # Scope  \r\n\r\nWeekdays  \n")).toBe("same");
    const withNotes = base + "\n## Updates\n- Analysis done ✅";
    expect(planChange(base, withNotes)).toBe("progress");
    expect(planChangedLines(base, withNotes)).toEqual({ added: [], removed: [] });
    expect(planChange(base, withNotes.replace("Weekdays", "Weekends"))).toBe("changed");
  });
});

describe("F7: get_project reads stay small", () => {
  it("leaves out a plan already read even with full, and keeps decided questions short", async () => {
    const { version } = (await view()).plan;
    const full = await call(ana, "get_project", { project_id: projectId, full: true, plan_version_seen: version });
    expect((full.value.plan as Record<string, unknown>).body_md).toBeUndefined();
    expect((full.value.plan as Record<string, unknown>).unchanged).toBe(true);
    const compact = await call(ana, "get_project", { project_id: projectId, plan_version_seen: version });
    const decided = (compact.value.decisions as Record<string, unknown>[]).filter((d) => d.status !== "open");
    expect(decided.length).toBeGreaterThan(0);
    for (const d of decided) {
      expect(d).not.toHaveProperty("options");
      expect(d).not.toHaveProperty("answers");
      expect(String(d.answer ?? "").length).toBeLessThanOrEqual(300);
    }
    expect(compact.text.length).toBeLessThan(full.text.length);
    expect(compact.text).not.toContain("\n  "); // compact JSON
  });
});

describe("F8: the database's own refusals reach the agent", () => {
  it("passes a raised message on, with its hint, and hides Postgres's own messages", () => {
    expect(toHuddleError({ code: "23514", routine: "exec_stmt_raise", message: "only whole-team decisions close early" }).message)
      .toBe("only whole-team decisions close early");
    expect(toHuddleError({ code: "P0001", routine: "exec_stmt_raise", message: "no.", hint: "Try this." }).message).toBe("no. Try this.");
    expect(toHuddleError({ code: "23514", routine: "ExecConstraints", message: "new row violates check constraint \"x\"" }).message)
      .toBe("Some input was missing, too long or malformed.");
    expect(toHuddleError({ code: "42501", routine: "exec_stmt_raise", message: "new row violates row-level security policy" }).message)
      .toBe("You don't have permission to do that.");
  });

  it("explains an edit that's too long instead of calling it malformed", async () => {
    const { tasks } = await getProject(ben.human, projectId);
    const t = tasks.find((x) => x.owner_member_id === benM)!;
    // Past the tool's own check: straight to the database through the service.
    await expect(editTask(ben.agent, { task_id: t.id, title: "x".repeat(201) }))
      .rejects.toMatchObject({ code: "invalid", message: "a task title is 1 to 200 characters" });
  });
});
