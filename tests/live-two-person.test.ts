// Live two-person check (Nov 18): two members both called "Casey Reed" (F1), For you matching the other
// Casey's next steps (F2), a handed-over task's state (F3), a new member's first whats_new (F4); and run 6's
// leftovers: repeated posts (F7), a re-checked post replacing the old one (F9), finding a post (F10).
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { closeDb, withActor, type Actor } from "@/lib/db";
import { setAgentKeysForTests } from "@/lib/agent-auth";
import { handleMcp } from "@/mcp/handler";
import { INSTRUCTIONS } from "@/mcp/server";
import { forYou, mentionPattern } from "@/services/for-you";
import { listContributions } from "@/services/handoff";
import { acceptInvite, createInvite, createProject, createTask, ensureProfile, getProject } from "@/services/projects";
import { superuser, useTestDb, type Person } from "./helpers";

const ISSUER = "https://auth.huddle.test/auth/v1";
let sign: (claims: Record<string, unknown>) => Promise<string>;

async function person(name: string, email: string): Promise<Person> {
  const id = randomUUID();
  await superuser`insert into auth.users (id, email) values (${id}, ${email})`;
  const human: Actor = { userId: id, via: "human" };
  await ensureProfile(human, { email, name });
  return { name, human, agent: { userId: id, via: "agent", clientId: `client-${randomUUID()}` } };
}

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
  const text = body.result.content[0].text as string;
  let value: unknown = text;
  try { value = JSON.parse(text); } catch { /* plain text */ }
  return { isError: !!body.result.isError, text, value: value as Record<string, unknown> };
}

async function team(owner: Person, others: Person[], title: string) {
  const projectId = await createProject(owner.human, title);
  const invite = await createInvite(owner.human, projectId);
  for (const p of others) await acceptInvite(p.human, invite);
  const v = await getProject(owner.human, projectId);
  const id = (p: Person) => v.members.find((m) => m.user_id === p.human.userId)!.id as string;
  return { projectId, id };
}

const label = (as: Person, member: string, full: boolean) =>
  withActor(as.human, async (tx) => (await tx`select member_label(${member}, ${full}) as l`)[0].l as string | null);

let casey: Person, taylor: Person, ana: Person;
let projectId: string, caseyM: string, taylorM: string, anaM: string;

beforeAll(async () => {
  await useTestDb();
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  setAgentKeysForTests(createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" }] }), ISSUER);
  sign = (claims) => new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(ISSUER).setIssuedAt().setExpirationTime("10m").sign(privateKey);
  casey = await person("Casey Reed", "casey.r@example.com");
  taylor = await person("Casey Reed", "taylor.p@example.org");
  ana = await person("Ana Lee", "ana.lee@example.com");
  const t = await team(casey, [taylor, ana], "Bus lane memo");
  projectId = t.projectId;
  [caseyM, taylorM, anaM] = [t.id(casey), t.id(taylor), t.id(ana)];
});

afterAll(async () => {
  await closeDb();
  await superuser.end();
});

describe("F1: same-name members are told apart", () => {
  it("adds the email's local part only when two members share a name", async () => {
    expect(await label(ana, caseyM, false)).toBe("Casey (casey.r)");
    expect(await label(ana, taylorM, false)).toBe("Casey (taylor.p)");
    expect(await label(ana, caseyM, true)).toBe("Casey Reed (casey.r)");
    expect(await label(ana, anaM, false)).toBe("Ana");
    expect(await label(ana, anaM, true)).toBe("Ana Lee");
    const v = await getProject(ana.human, projectId);
    expect(v.members.map((m) => [m.name, m.short_name])).toEqual([
      ["Casey Reed (casey.r)", "Casey (casey.r)"], ["Casey Reed (taylor.p)", "Casey (taylor.p)"], ["Ana Lee", "Ana"],
    ]);
  });

  it("uses the whole name when only first names collide, and the whole email when local parts do too", async () => {
    const a = await person("Sam Ortiz", "sam@uni-a.edu");
    const b = await person("Sam Chen", "sam.chen@uni-b.edu");
    const c = await person("Sam Chen", "sam.chen@uni-c.edu");
    const two = await team(a, [b], "First names");
    expect(await label(a, two.id(a), false)).toBe("Sam Ortiz");
    expect(await label(a, two.id(b), false)).toBe("Sam Chen");
    expect(await label(a, two.id(b), true)).toBe("Sam Chen");
    await acceptInvite(c.human, await createInvite(a.human, two.projectId));
    const v = await getProject(a.human, two.projectId);
    const cM = v.members.find((m) => m.user_id === c.human.userId)!.id as string;
    expect(await label(a, cM, false)).toBe("Sam (sam.chen@uni-c.edu)");
    // Names stay private to the project: an outsider gets nothing.
    expect(await label(ana, cM, false)).toBeNull();
  });

  it("the database's refusals name the right Casey", async () => {
    const tk = await createTask(casey.human, projectId, { title: "Data outputs", ownerMemberId: caseyM });
    const r = await call(taylor, "edit_task", { task_id: tk, title: "Mine now" });
    expect(r.value).toMatchObject({ error: "forbidden" });
    expect(r.value.message).toContain("this task is Casey (casey.r)'s; only Casey (casey.r) (or their agent) edits it");
  });

  it("a question for both Caseys says which is which, with their member ids", async () => {
    const r = await call(ana, "request_human", { project_id: projectId, question: "Chart or table?", for_member_ids: [caseyM, taylorM] });
    expect(r.value).toMatchObject({ for: "Casey (casey.r) and Casey (taylor.p)", for_member_ids: [caseyM, taylorM] });
    const one = await call(ana, "request_human", { project_id: projectId, question: "Meeting day?", for_member_id: taylorM });
    expect(one.value).toMatchObject({ for: "Casey (taylor.p)", for_member_id: taylorM });
    const v = await getProject(casey.human, projectId);
    const group = v.decisions.find((d) => d.id === r.value.decision_id)!;
    expect(group.for_name).toBe("Casey (casey.r) and Casey (taylor.p)");
    expect(group.waiting_for.map((w) => w.name)).toEqual(["Casey (casey.r)", "Casey (taylor.p)"]);
    // The asker's agent sees who still has to answer, by name and id.
    const news = (await call(ana, "whats_new", { project_id: projectId })).value.decisions as {
      team_requests_in_progress: { id: string; still_waiting_for: string[]; still_waiting_for_member_ids: string[] }[];
    };
    expect(news.team_requests_in_progress.find((d) => d.id === r.value.decision_id)).toMatchObject({
      still_waiting_for: ["Casey (casey.r)", "Casey (taylor.p)"], still_waiting_for_member_ids: [caseyM, taylorM],
    });
    for (const id of [r.value.decision_id, one.value.decision_id]) await call(ana, "close_request", { decision_id: id, reason: "test" });
  });

  it("names nobody differently when names don't collide", async () => {
    const a = await person("Priya Nair", "priya@example.com");
    const b = await person("Leo Park", "leo@example.com");
    const t = await team(a, [b], "No collisions");
    expect(await label(a, t.id(b), false)).toBe("Leo");
    expect((await getProject(a.human, t.projectId)).members.map((m) => m.name)).toEqual(["Priya Nair", "Leo Park"]);
  });

  it("tells agents how teammates with the same name are written", () => {
    expect(INSTRUCTIONS).toContain("Casey (casey.r)");
    expect(INSTRUCTIONS).toContain("use member ids in tools");
  });
});

describe("F2: For you's next steps match the member, not a shared first name", () => {
  const post = (p: Person, summary: string, next_step: string) =>
    call(p, "post_contribution", { project_id: projectId, summary, next_step, based_on_version: 1 });

  it("a next step for one Casey reaches only that Casey; a bare shared first name reaches neither", async () => {
    await post(ana, "Data outputs reviewed", "Casey (taylor.p): check the chart labels by Friday.");
    await post(ana, "Plan notes", "Casey: review the data outputs.");
    const forTaylor = (await forYou(taylor.human, projectId, null)).mentions.map((m) => m.nextStep);
    const forCasey = (await forYou(casey.human, projectId, null)).mentions.map((m) => m.nextStep);
    expect(forTaylor).toEqual(["Casey (taylor.p): check the chart labels by Friday."]);
    expect(forCasey).toEqual([]);
  });

  it("matches names as whole words", () => {
    expect(mentionPattern("Ana")!.test("Ana: send the numbers")).toBe(true);
    expect(mentionPattern("Ana")!.test("Banana stand")).toBe(false);
    expect(mentionPattern("Casey (taylor.p)")!.test("taylor.p please check")).toBe(true);
    expect(mentionPattern("Casey (taylor.p)")!.test("Casey please check")).toBe(false);
    expect(mentionPattern("Casey Reed")!.test("casey reed: check")).toBe(true);
    expect(mentionPattern("A")).toBeNull();
  });

  it("still matches a first name nobody else in the team has", async () => {
    await post(casey, "Methods drafted", "Ana: read the methods section.");
    expect((await forYou(ana.human, projectId, null)).mentions.map((m) => m.nextStep)).toContain("Ana: read the methods section.");
  });
});

describe("F3: a handed-over task shows the state it's in", () => {
  it("the card, the hand-off reply and the take-over reply carry the state", async () => {
    const tk = await createTask(casey.human, projectId, { title: "Ridership table", ownerMemberId: caseyM });
    expect((await call(casey, "set_task_state", { task_id: tk, state: "in_review" })).isError).toBe(false);
    const r = await call(casey, "hand_off_task", { task_id: tk, to_member_id: taylorM, note: "Please review" });
    expect(r.value).toMatchObject({
      state: "in_review", state_note: "In review: the work is done and waiting for review.",
      owner_member_id: caseyM, owner: "Casey (casey.r)", offered_to: taylorM, offered_to_name: "Casey (taylor.p)",
    });
    expect(r.value.next).toContain("In review");
    expect((await forYou(taylor.human, projectId, null)).offers).toEqual([
      { id: tk, title: "Ridership table", state: "in_review", from: "Casey Reed (casey.r)", note: "Please review" },
    ]);
    // Taylor accepts; it's his, still in review.
    expect((await call(taylor, "set_task_state", { task_id: tk, state: "accepted" })).isError).toBe(false);
    const v = await getProject(casey.human, projectId);
    expect(v.tasks.find((t) => t.id === tk)).toMatchObject({ owner_member_id: taylorM, state: "in_review" });

    // Taking it back over: the request and the answer say which Casey and what state.
    const ask = await call(casey, "take_over_task", { task_id: tk, note: "I'll finish the review" });
    expect(ask.value).toMatchObject({ outcome: "requested", state: "in_review", owner_member_id: taylorM, owner: "Casey (taylor.p)",
      takeover_by: caseyM, takeover_by_name: "Casey (casey.r)" });
    expect(ask.value.next).toContain("It stays Casey (taylor.p)'s until Casey (taylor.p)");
    const yes = await call(taylor, "answer_takeover", { task_id: tk, accept: true });
    expect(yes.value).toMatchObject({ accepted: true, owner_member_id: caseyM, state: "in_review" });
    expect(yes.value.next).toContain("Casey (casey.r)'s now");
  });

  it("an offer to anyone shows its state too", async () => {
    const tk = await createTask(ana.human, projectId, { title: "Map figure", ownerMemberId: anaM });
    await call(ana, "set_task_state", { task_id: tk, state: "in_progress" });
    await call(ana, "hand_off_task", { task_id: tk, anyone: true });
    expect((await forYou(casey.human, projectId, null)).openOffers).toContainEqual(
      { id: tk, title: "Map figure", state: "in_progress", from: "Ana Lee", note: null });
    const tasks = (await call(taylor, "whats_new", { project_id: projectId })).value.tasks as { offered_to_anyone: unknown[] };
    expect(tasks.offered_to_anyone).toContainEqual(expect.objectContaining({
      task_id: tk, state: "in_progress", offered_by: "Ana Lee", offered_by_member_id: anaM,
    }));
    await call(ana, "hand_off_task", { task_id: tk, to_member_id: null });
  });
});

describe("F4: a new member's first whats_new starts with the latest events", () => {
  it("returns the latest 20 events and says how to read older ones", async () => {
    const owner = await person("Maya Ross", "maya@example.com");
    const t = await team(owner, [], "Long history");
    for (let i = 0; i < 30; i++) await createTask(owner.human, t.projectId, { title: `Task ${i}` });
    const late = await person("Dev Shah", "dev@example.com");
    await acceptInvite(late.human, await createInvite(owner.human, t.projectId));
    const [{ total }] = await superuser`select count(*)::int as total from events where project_id = ${t.projectId}`;

    const first = (await call(late, "whats_new", { project_id: t.projectId })).value as {
      events: { id: number; type: string }[]; earlier_events: { skipped: number; note: string }; has_more: boolean; next_cursor: number;
    };
    expect(first.events).toHaveLength(20);
    expect(first.events.at(-1)!.type).toBe("member_joined");
    expect(first.earlier_events.skipped).toBe(total - 20);
    expect(first.earlier_events.note).toContain("cursor: 0");
    expect(first.has_more).toBe(false);

    // cursor: 0 reads from the start; after mark_read the cursor is saved and no note comes back.
    const all = (await call(late, "whats_new", { project_id: t.projectId, cursor: 0 })).value as { events: unknown[]; earlier_events?: unknown };
    expect(all.events.length).toBe(Math.min(total, 50));
    expect(all.earlier_events).toBeUndefined();
    await call(late, "mark_read", { project_id: t.projectId, feed_cursor: first.next_cursor });
    const again = (await call(late, "whats_new", { project_id: t.projectId })).value as { events: unknown[]; earlier_events?: unknown };
    expect(again.events).toEqual([]);
    expect(again.earlier_events).toBeUndefined();
  });

  it("a small project's first whats_new has everything and no note", async () => {
    const owner = await person("Kim Lee", "kim@example.com");
    const t = await team(owner, [], "Short history");
    const r = (await call(owner, "whats_new", { project_id: t.projectId })).value as { events: unknown[]; earlier_events?: unknown };
    expect(r.events.length).toBeGreaterThan(0);
    expect(r.earlier_events).toBeUndefined();
  });
});

describe("run 6 F7, F9, F10: repeats, replacements and finding a post", () => {
  const announcement = "Instructor announcement, Tue Nov 18: each team must choose its format by Tuesday at 8 pm and post it on " +
    "the course site. Teams that present in person get ten minutes plus five for questions; recorded videos are at most twelve " +
    "minutes. Late choices default to a recorded video. The final memo is due Friday at 11:59 pm Pacific, as a single PDF.";

  it("refuses text already posted word for word, unless confirmed", async () => {
    const first = await call(casey, "post_contribution", { project_id: projectId, summary: "Saved the instructor's Tuesday announcement about choosing the presentation format.",
      details_md: `Context.\n\n${announcement}`, based_on_version: 1 });
    expect(first.isError).toBe(false);
    const again = await call(taylor, "post_contribution", { project_id: projectId, summary: "Course announcement about the format",
      details_md: `From the course site:\n\n${announcement.replace(/ /g, "  ").toUpperCase()}`, based_on_version: 1 });
    expect(again.value).toMatchObject({ error: "conflict" });
    expect(again.value.message).toContain(`Casey Reed (casey.r)'s agent's contribution ${first.value.contribution_id}`);
    expect(again.value.message).toContain("Nothing was saved");
    const forced = await call(taylor, "post_contribution", { project_id: projectId, summary: "Course announcement about the format",
      details_md: announcement, based_on_version: 1, confirm_repeat: true });
    expect(forced.isError).toBe(false);
    // The same summary again, word for word, is a repeat too.
    const sameSummary = await call(ana, "post_contribution", { project_id: projectId, summary: "Saved the instructor's Tuesday announcement about choosing the presentation format.",
      based_on_version: 1 });
    expect(sameSummary.value).toMatchObject({ error: "conflict" });
    expect(sameSummary.value.message).toContain("already posted a contribution with this summary");
    // Short quotes are fine.
    const quote = await call(ana, "post_contribution", { project_id: projectId, summary: "Format plan",
      details_md: "We go with a recorded video. Late choices default to a recorded video.", based_on_version: 1 });
    expect(quote.isError).toBe(false);
  });

  it("a re-checked post replaces its author's earlier one, on the page and for agents", async () => {
    const old = await call(ana, "post_contribution", { project_id: projectId, summary: "Ridership counts: 123 rows after cleaning",
      based_on_version: 1 });
    const fresh = await call(ana, "post_contribution", { project_id: projectId, summary: "Ridership counts re-checked: 120 rows",
      based_on_version: 1, replaces_contribution_id: old.value.contribution_id });
    expect(fresh.value).toMatchObject({ replaces_contribution_id: old.value.contribution_id });
    const read = (await call(casey, "get_contribution", { contribution_id: old.value.contribution_id })).value;
    expect(read).toMatchObject({ replaced_by: fresh.value.contribution_id });
    expect(read.replaced_note).toContain(fresh.value.contribution_id as string);
    const page = await listContributions(casey.human, projectId);
    expect(page.items.find((c) => c.id === old.value.contribution_id)).toMatchObject({ replaced_by: fresh.value.contribution_id });
    expect(page.items.find((c) => c.id === fresh.value.contribution_id)).toMatchObject({ replaces: old.value.contribution_id });
    const v = await getProject(casey.human, projectId);
    expect(v.recent_contributions.find((c) => c.id === old.value.contribution_id)).toMatchObject({ replaced_by: fresh.value.contribution_id });
    // Only your own person's posts.
    const theirs = await call(casey, "post_contribution", { project_id: projectId, summary: "My take on the counts",
      based_on_version: 1, replaces_contribution_id: fresh.value.contribution_id });
    expect(theirs.value).toMatchObject({ error: "forbidden" });
  });

  it("finds posts by words, task or author", async () => {
    const tk = await createTask(ana.human, projectId, { title: "Upload the memo", ownerMemberId: anaM });
    await call(ana, "post_contribution", { project_id: projectId, task_id: tk, summary: "Uploaded the memo",
      details_md: "Submitted on the course site; the receipt number is R-4471.", based_on_version: 1 });
    const byWord = (await call(casey, "find_contributions", { project_id: projectId, query: "receipt number" })).value as {
      contributions: { summary: string; match?: string; author_member_id: string }[];
    };
    expect(byWord.contributions).toHaveLength(1);
    expect(byWord.contributions[0]).toMatchObject({ summary: "Uploaded the memo", author_member_id: anaM });
    expect(byWord.contributions[0].match).toContain("R-4471");
    const byTask = (await call(casey, "find_contributions", { project_id: projectId, task_id: tk })).value as { contributions: unknown[] };
    expect(byTask.contributions).toHaveLength(1);
    const byAuthor = (await call(casey, "find_contributions", { project_id: projectId, author_member_id: taylorM })).value as {
      contributions: { author: string }[];
    };
    expect(byAuthor.contributions.every((c) => c.author === "Casey Reed (taylor.p)")).toBe(true);
    // Wildcards are literal.
    expect(((await call(casey, "find_contributions", { project_id: projectId, query: "%%" })).value as { contributions: unknown[] })
      .contributions).toEqual([]);
    expect((await call(casey, "find_contributions", { project_id: projectId })).value).toMatchObject({ error: "invalid" });
  });
});
