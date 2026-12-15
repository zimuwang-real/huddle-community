// Free-play run 4 leftovers: For you agrees with Needs you (F4, F6), a decision id passed to
// answer_question explains itself (F5), input limits say what to do or are handled (14 refusals),
// and a plan change that only records progress gets a warning.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { closeDb } from "@/lib/db";
import { setAgentKeysForTests } from "@/lib/agent-auth";
import { handleMcp } from "@/mcp/handler";
import { forYou } from "@/services/for-you";
import { getContribution, markRead } from "@/services/handoff";
import { acceptInvite, createInvite, createProject, cutAtWord, getProject, looksLikeStatus } from "@/services/projects";
import { makePerson, superuser, useTestDb, type Person } from "./helpers";

const ISSUER = "https://auth.huddle.test/auth/v1";
let sign: (claims: Record<string, unknown>) => Promise<string>;
let ana: Person, ben: Person;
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

const plan = async () => (await getProject(ana.human, projectId)).plan;

beforeAll(async () => {
  await useTestDb();
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  setAgentKeysForTests(createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" }] }), ISSUER);
  sign = (claims) => new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(ISSUER).setIssuedAt().setExpirationTime("10m").sign(privateKey);
  [ana, ben] = await Promise.all(["Ana", "Ben"].map(makePerson));
  projectId = await createProject(ana.human, "Run 4");
  await acceptInvite(ben.human, await createInvite(ana.human, projectId));
  const view = await getProject(ana.human, projectId);
  anaM = view.my_member_id;
  benM = view.members.find((m) => m.name === "Ben")!.id;
});

afterAll(async () => {
  await closeDb();
  await superuser.end();
});

describe("For you agrees with Needs you", () => {
  it("drops a question once the agent has handled it, even without a written answer (run 4 F4)", async () => {
    const q = await call(ana, "ask_question", { project_id: projectId, to_member_id: benM, question: "Is your scope still pending?" });
    expect((await forYou(ben.human, projectId, null)).questions.map((x) => x.text)).toEqual(["Is your scope still pending?"]);
    await call(ben, "whats_new", { project_id: projectId });
    await markRead(ben.agent, projectId, { messageIds: [String(q.value.question_id)] });
    expect((await forYou(ben.human, projectId, null)).questions).toEqual([]);
  });

  it("counts decisions that need you, so it never says 'nothing new' beside them (run 4 F6)", async () => {
    const visit = new Date(Date.now() - 60_000);
    const before = await forYou(ana.human, projectId, visit);
    expect(before.changes.decisions).toBe(0);
    await call(ben, "request_human", { project_id: projectId, question: "Cover Q3 or not?", for_member_id: anaM });
    await call(ben, "request_human", { project_id: projectId, question: "Which coverage threshold?" }); // whole team
    const after = await forYou(ana.human, projectId, visit);
    expect(after.changes.decisions).toBe(2);
    expect(after.decisionsWaiting).toBe(2);
    // On a later visit they're no longer new, but still waiting.
    const later = await forYou(ana.human, projectId, new Date());
    expect(later.changes.decisions).toBe(0);
    expect(later.decisionsWaiting).toBe(2);
  });
});

describe("a decision id passed to answer_question (run 4 F5)", () => {
  it("says it's a decision a person answers on the page", async () => {
    const news = await call(ana, "whats_new", { project_id: projectId });
    const decisions = news.value.decisions as { waiting_for_your_person: { id: string }[]; how_to_answer?: string };
    expect(decisions.how_to_answer).toContain("Needs you");
    const r = await call(ana, "answer_question", { question_id: decisions.waiting_for_your_person[0].id, answer: "Yes" });
    expect(r.value).toMatchObject({ error: "invalid" });
    expect(String(r.value.message)).toContain("decision for a person");
    expect(String(r.value.message)).toContain("Needs you");
    // The asking agent hears where the answer will come back instead.
    const mine = await call(ben, "answer_question", { question_id: decisions.waiting_for_your_person[0].id, answer: "x" });
    expect(String(mine.value.message)).toContain("answers_to_your_requests");
    // A made-up id is still not found.
    const none = await call(ana, "answer_question", { question_id: "00000000-0000-0000-0000-000000000000", answer: "x" });
    expect(none.value).toMatchObject({ error: "not_found" });
  });
});

describe("input limits", () => {
  it("cuts a long change_summary to 300 characters at a word, and says so", async () => {
    const { version } = await plan();
    const long = `Recorded the agreed scope: ${"weekday evening ridership by route and stop, ".repeat(10)}end.`;
    const r = await call(ana, "update_plan", { project_id: projectId, based_on_version: version, body_md: "## Goal\nWeekday evenings", change_summary: long });
    expect(r.isError).toBe(false);
    expect(r.value.change_summary_note).toContain("300");
    const now = await plan();
    expect(now.change_summary!.length).toBeLessThanOrEqual(300);
    expect(now.change_summary!.endsWith("…")).toBe(true);
  });

  it("keeps a local path given as an evidence url as text in the note, instead of refusing the post", async () => {
    const r = await call(ben, "post_contribution", {
      project_id: projectId, summary: "Cleaned the ridership data.", based_on_version: (await plan()).version,
      evidence: [
        { title: "Figure 1", url: "/private/var/folders/xy/figure1.png" },
        { title: "City open data", url: "https://data.example.gov/ridership" },
      ],
    });
    expect(r.isError).toBe(false);
    expect(r.value.evidence_note).toContain("Figure 1");
    const c = await getContribution(ana.agent, String(r.value.contribution_id)) as unknown as { evidence: { title: string; url?: string; note?: string }[] };
    expect(c.evidence).toEqual([
      { title: "Figure 1", note: "Not a link: /private/var/folders/xy/figure1.png" },
      { title: "City open data", url: "https://data.example.gov/ridership" },
    ]);
  });

  it("refuses details_md over 20,000 characters, saying the limit and what to do", async () => {
    const r = await call(ben, "post_contribution", {
      project_id: projectId, summary: "The whole archive.", based_on_version: (await plan()).version, details_md: "QUJD".repeat(5001),
    });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("details_md is limited to 20,000 characters");
    expect(r.text).toContain("second contribution");
    expect(r.text).toContain("base64");
  });

  it("states the limits where the agent reads them", async () => {
    const token = await sign({ sub: ana.agent.userId, client_id: ana.agent.clientId, role: "authenticated" });
    const res = await handleMcp(new Request("https://huddle.test/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18", authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    }));
    const tools = (await res.json()).result.tools as { name: string; description: string; inputSchema: { properties: Record<string, { description?: string }> } }[];
    const post = tools.find((t) => t.name === "post_contribution")!;
    expect(post.description).toContain("20,000");
    expect(post.inputSchema.properties.details_md.description).toContain("20,000");
    const update = tools.find((t) => t.name === "update_plan")!;
    expect(update.inputSchema.properties.change_summary.description).toContain("300");
  });
});

describe("the plan isn't a status log", () => {
  it("refuses a plan change that only records progress, and not a real change", async () => {
    const base = "## Goal\nWeekday evenings\n\n## Who does what\n- Ana: survey\n- Ben: analysis";
    let { version } = await plan();
    await call(ana, "update_plan", { project_id: projectId, based_on_version: version, body_md: base, change_summary: "Who does what" });
    ({ version } = await plan());
    // Since run 5 (F6) it isn't saved unless the agent confirms; tests/run5-findings.test.ts covers that.
    const status = await call(ana, "update_plan", {
      project_id: projectId, based_on_version: version, change_summary: "Status update",
      body_md: `${base}\n\n## Status\n- Survey draft delivered Nov 14\n- Analysis done for weekdays`,
    });
    expect(status.isError).toBe(true);
    expect(status.text).toContain("progress update");

    ({ version } = await plan());
    const real = await call(ana, "update_plan", {
      project_id: projectId, based_on_version: version, change_summary: "Narrowed to stops near campus",
      body_md: base.replace("Weekday evenings", "Weekday evenings at stops within 1 km of campus"),
    });
    expect(real.isError).toBe(false);
  });

  it("tells progress from plan text", () => {
    expect(looksLikeStatus("## Plan\n- Ana: survey", "## Plan\n- Ana: survey\n- Survey posted ✅", "Progress")).toBe(true);
    expect(looksLikeStatus("## Plan\n- Ana: survey", "## Plan\n- Ana: survey\n- Cy: slides by Dec 3", "Added Cy")).toBe(false);
    expect(looksLikeStatus("same", "same", "nothing")).toBe(false);
    expect(cutAtWord("short", 300)).toBe("short");
    expect(cutAtWord("one two three four", 10)).toBe("one two…");
  });
});
