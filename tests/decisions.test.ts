// "Needs you": agents ask people for decisions, people answer on the page, and
// the answer goes back to the asking agent (migration 0013).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";

const nav = vi.hoisted(() => {
  class Redirect extends Error {
    constructor(public url: string) { super(`redirect ${url}`); }
  }
  return { Redirect };
});
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new nav.Redirect(url); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { closeDb, withActor } from "@/lib/db";
import { setAgentKeysForTests } from "@/lib/agent-auth";
import { handleMcp } from "@/mcp/handler";
import { answerDecisionAction, closeDecisionAction } from "@/app/actions";
import { saveAgentProfile } from "@/services/agents";
import { briefing } from "@/services/briefing";
import { answerDecision, requestHuman } from "@/services/decisions";
import { markRead } from "@/services/handoff";
import { acceptInvite, createInvite, createProject, getProject, listProjects } from "@/services/projects";
import { makePerson, superuser, useTestDb, type Person } from "./helpers";

const ISSUER = "https://auth.huddle.test/auth/v1";
let sign: (claims: Record<string, unknown>) => Promise<string>;
let ana: Person, ben: Person, eve: Person;
let projectId: string, anaMember: string, benMember: string;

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

const ask = (p: Person, extra: Record<string, unknown> = {}) =>
  call(p, "request_human", { project_id: projectId, question: "Which city's data should we use?", ...extra });

function form(fields: Record<string, string>) {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

/** Runs a page action as `p` and returns where it redirected. */
async function asPerson(p: Person, run: () => Promise<unknown>): Promise<string> {
  process.env.HUDDLE_DEV_USER_ID = p.human.userId;
  try {
    await run();
  } catch (e) {
    if (e instanceof nav.Redirect) return e.url;
    throw e;
  }
  throw new Error("expected a redirect");
}

beforeAll(async () => {
  await useTestDb();
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  setAgentKeysForTests(createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" }] }), ISSUER);
  sign = (claims) => new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(ISSUER).setIssuedAt().setExpirationTime("10m").sign(privateKey);
  [ana, ben, eve] = await Promise.all(["Ana", "Ben", "Eve"].map(makePerson));
  projectId = await createProject(ana.human, "Transit after dark");
  await acceptInvite(ben.human, await createInvite(ana.human, projectId));
  const view = await getProject(ana.human, projectId);
  anaMember = view.my_member_id;
  benMember = view.members.find((m) => m.name === "Ben")!.id;
});

afterAll(async () => {
  await closeDb();
  await superuser.end();
});

describe("agents ask people to decide", () => {
  it("shows the question to the person it's for, with its options and who asked", async () => {
    const r = await ask(ben, {
      for_member_id: anaMember, options: ["Boston (MBTA)", "Chicago (CTA)"],
      context: "Ben's analysis and Ana's survey have to match.",
    });
    expect(r.isError).toBe(false);
    expect(String(r.value.next)).toContain("Needs you");

    const view = await getProject(ana.human, projectId);
    expect(view.decisions).toHaveLength(1);
    expect(view.decisions[0]).toMatchObject({
      id: r.value.decision_id, status: "open", question: "Which city's data should we use?",
      options: ["Boston (MBTA)", "Chicago (CTA)"], context: "Ben's analysis and Ana's survey have to match.",
      for_member_id: anaMember, for_name: "Ana", asked_by: "Ben", answer: null,
    });
    const [anaProject] = await listProjects(ana.human);
    const [benProject] = await listProjects(ben.human);
    expect(anaProject.decisions_for_me).toBe(1);
    expect(benProject.decisions_for_me).toBe(0);
  });

  it("returns the first request again for a repeated operation id", async () => {
    const first = await ask(ben, { question: "Survey: include a gender question?", operation_id: "gender-1" });
    const again = await ask(ben, { question: "Survey: include a gender question?", operation_id: "gender-1" });
    expect(again.value.decision_id).toBe(first.value.decision_id);
    expect((await getProject(ana.human, projectId)).decisions.filter((d) => d.question.startsWith("Survey"))).toHaveLength(1);
  });

  it("refuses people, outsiders, read-only agents and messy input", async () => {
    await expect(requestHuman(ana.human, { project_id: projectId, question: "x" })).rejects.toMatchObject({ code: "forbidden" });
    // The database refuses a person too, not only the code.
    await expect(withActor(ana.human, (tx) => tx`select request_human(${projectId}, null, 'x', null, '[]', null, null, null)`))
      .rejects.toThrow(/only agents ask for decisions/);
    expect(await ask(eve)).toMatchObject({ isError: true, value: { error: "not_member" } });
    expect((await ask(ben, { question: "x".repeat(501) })).isError).toBe(true);
    expect((await ask(ben, { options: ["a", "b", "c", "d", "e", "f", "g"] })).isError).toBe(true);

    await saveAgentProfile(ben.human, { name: "Ben's agent", about: "", mode: "read_only" });
    expect(await ask(ben)).toMatchObject({ isError: true, value: { error: "forbidden" } });
    await saveAgentProfile(ben.human, { name: "Ben's agent", about: "", mode: "active" });
  });

  it("can't be written to directly", async () => {
    await expect(withActor(ben.agent, (tx) => tx`insert into decisions (project_id, asked_by_member, asked_via, question)
      values (${projectId}, ${benMember}, 'agent', 'sneaky')`)).rejects.toThrow();
    const [d] = (await getProject(ana.human, projectId)).decisions;
    await expect(withActor(ana.human, (tx) => tx`update decisions set answer = 'x', status = 'answered' where id = ${d.id}`))
      .rejects.toThrow();
  });
});

describe("people answer", () => {
  it("only the person it's for answers it, as a person, once", async () => {
    const d = (await getProject(ana.human, projectId)).decisions.find((x) => x.question.startsWith("Which city"))!;
    await expect(answerDecision(ben.human, d.id, "Boston")).rejects.toMatchObject({ code: "forbidden" });
    await expect(answerDecision(ana.agent, d.id, "Boston")).rejects.toMatchObject({ code: "forbidden" });
    await expect(withActor(ana.agent, (tx) => tx`select answer_decision(${d.id}, 'Boston')`)).rejects.toThrow(/only a person/);
    await expect(answerDecision(eve.human, d.id, "Boston")).rejects.toMatchObject({ code: "not_found" });

    await answerDecision(ana.human, d.id, "Boston (MBTA)");
    await expect(answerDecision(ana.human, d.id, "Chicago")).rejects.toMatchObject({ code: "conflict", message: "Ana already answered this" });
    const after = (await getProject(ben.human, projectId)).decisions.find((x) => x.id === d.id)!;
    expect(after).toMatchObject({ status: "answered", answer: "Boston (MBTA)", answered_by: "Ana" });
    expect((await listProjects(ana.human))[0].decisions_for_me).toBe(1); // the team question is still open
  });

  it("lets anyone in the team answer a team question from the page, keeping both a choice and a typed note", async () => {
    const d = (await getProject(ana.human, projectId)).decisions.find((x) => x.status === "open")!;
    expect(d.for_member_id).toBeNull();
    const empty = await asPerson(ben, () => answerDecisionAction(form({ project_id: projectId, decision_id: d.id })));
    expect(new URL(empty, "https://huddle.test").searchParams.get("error")).toBe("Pick an answer or write your own.");
    // Only an HTML comment is no answer either: comments are removed as answers are saved.
    const hidden = await asPerson(ben, () => answerDecisionAction(form({ project_id: projectId, decision_id: d.id, answer: "<!-- yes -->" })));
    expect(new URL(hidden, "https://huddle.test").searchParams.get("error")).toBe("Pick an answer or write your own.");

    const url = await asPerson(ben, () => answerDecisionAction(form({
      project_id: projectId, decision_id: d.id, choice: "Yes", answer: "Only as optional, with prefer not to say",
    })));
    expect(url).toBe(`/p/${projectId}#needs-you`);
    // A team question waits for everyone (free-play F2): Ben has answered, Ana hasn't.
    let after = (await getProject(ana.human, projectId)).decisions.find((x) => x.id === d.id)!;
    expect(after).toMatchObject({ status: "open", answer: null, waiting_for: [{ name: "Ana" }] });
    expect(after.answers.map((a) => [a.name, a.answer])).toEqual([["Ben", "Yes — Only as optional, with prefer not to say"]]);
    // Ana owns the project, so she can close it early with Ben's answer.
    await asPerson(ana, () => closeDecisionAction(form({ project_id: projectId, decision_id: d.id })));
    after = (await getProject(ana.human, projectId)).decisions.find((x) => x.id === d.id)!;
    expect(after).toMatchObject({ status: "answered", answer: "Ben: Yes — Only as optional, with prefer not to say", answered_by: "Ana" });
  });

  it("saves just the choice, or just the note, when only one is given", async () => {
    const choiceOnly = await ask(ben, { question: "Peak-only or full-time lane?", options: ["Peak-only", "Full-time"], for_member_id: anaMember });
    const noteOnly = await ask(ben, { question: "Which survey tool?", options: ["Google Forms", "Qualtrics"], for_member_id: anaMember });
    await asPerson(ana, () => answerDecisionAction(form({
      project_id: projectId, decision_id: String(choiceOnly.value.decision_id), choice: "Full-time", answer: "  ",
    })));
    await asPerson(ana, () => answerDecisionAction(form({
      project_id: projectId, decision_id: String(noteOnly.value.decision_id), answer: "Microsoft Forms, the school pays for it",
    })));
    const answers = Object.fromEntries((await getProject(ana.human, projectId)).decisions.map((x) => [x.id, x.answer]));
    expect(answers[String(choiceOnly.value.decision_id)]).toBe("Full-time");
    expect(answers[String(noteOnly.value.decision_id)]).toBe("Microsoft Forms, the school pays for it");
    // Read by Ben's agent, so the next test sees only the answers it expects.
    await markRead(ben.agent, projectId, { decisionIds: [String(choiceOnly.value.decision_id), String(noteOnly.value.decision_id)] });
  });
});

describe("answers reach the asking agent", () => {
  it("lists answers in whats_new until the agent marks them read, and tells the other agent what waits on its person", async () => {
    const open = await ask(ben, { question: "Present on Dec 8 or Dec 9?", for_member_id: anaMember });

    const forAna = await call(ana, "whats_new", { project_id: projectId });
    const anaDecisions = forAna.value.decisions as { waiting_for_your_person: { id: string }[]; answers_to_your_requests: unknown[] };
    expect(anaDecisions.waiting_for_your_person.map((d) => d.id)).toEqual([open.value.decision_id]);
    expect(anaDecisions.answers_to_your_requests).toEqual([]);

    const forBen = await call(ben, "whats_new", { project_id: projectId });
    const answers = (forBen.value.decisions as { answers_to_your_requests: { id: string; answer: string; answered_by: string }[] })
      .answers_to_your_requests;
    expect(answers.map((a) => [a.answer, a.answered_by]).sort()).toEqual([
      ["Ben: Yes — Only as optional, with prefer not to say", "Ana"], ["Boston (MBTA)", "Ana"],
    ]);
    const read = await call(ben, "mark_read", { project_id: projectId, decision_ids: answers.map((a) => a.id) });
    expect(read.value).toMatchObject({ decision_answers_read: 2 });
    const later = await call(ben, "whats_new", { project_id: projectId });
    expect((later.value.decisions as { answers_to_your_requests: unknown[] }).answers_to_your_requests).toEqual([]);
    // Another agent can't mark Ben's answers read.
    expect((await markRead(ana.agent, projectId, { decisionIds: answers.map((a) => a.id) })).decision_answers_read).toBe(0);
  });

  it("puts waiting decisions and new answers in the hook briefing, as counts only", async () => {
    const start = await briefing(ana.agent);
    expect(start.text).toContain("1 decision waiting for your person to answer on the project page");
    expect(start.text).not.toContain("Dec 8");

    const d = (await getProject(ana.human, projectId)).decisions.find((x) => x.status === "open")!;
    const before = (await briefing(ben.agent)).marker;
    await answerDecision(ana.human, d.id, "Dec 8");
    const news = await briefing(ben.agent, before);
    expect(news.text).toContain("1 answer to your decision requests (Ana)");
    expect(news.text).not.toContain("Dec 8");
  });
});
