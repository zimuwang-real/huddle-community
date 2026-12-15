// Setting a project up: people add course context and preferences, an agent
// drafts the plan and suggests who does what, and people edit and confirm.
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
vi.mock("@/lib/supabase/server", () => ({
  supabaseServer: async () => ({ auth: { getClaims: async () => ({ data: null }) } }),
}));

import { closeDb, withActor } from "@/lib/db";
import { setAgentKeysForTests } from "@/lib/agent-auth";
import { handleMcp } from "@/mcp/handler";
import {
  addContextAction, answerMyTaskAction, confirmPlanAction, discardPlanDraftAction, removeContextAction, reviewSuggestedTasksAction,
  savePreferencesAction,
} from "@/app/actions";
import { saveAgentProfile } from "@/services/agents";
import { acceptInvite, createInvite, createProject, getProject, savePlan } from "@/services/projects";
import { addContext, answerMyTask, draftPlan, listContext, reviewSuggestedTasks, savePreferences, suggestTasks } from "@/services/setup";
import { forYou } from "@/services/for-you";
import { makePerson, superuser, useTestDb, type Person } from "./helpers";

const ISSUER = "https://auth.huddle.test/auth/v1";
let sign: (claims: Record<string, unknown>) => Promise<string>;
let ana: Person, ben: Person, eve: Person;
let projectId: string, anaMember: string, benMember: string;

/** Calls one connector tool as `p`'s agent and returns the parsed result. */
async function tool(p: Person, name: string, args: Record<string, unknown> = {}) {
  const token = await sign({ sub: p.human.userId, role: "authenticated", client_id: p.agent.clientId });
  const res = await handleMcp(new Request("https://huddle.test/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json", accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18", authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }));
  const { result } = await res.json();
  return { isError: !!result.isError, value: JSON.parse(result.content[0].text) };
}

function form(fields: Record<string, string | File>) {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.append(k, v);
  return f;
}

/** Runs a page action as `p` and returns where it redirected. */
async function as(p: Person, run: () => Promise<unknown>): Promise<string> {
  process.env.HUDDLE_DEV_USER_ID = p.human.userId;
  try {
    await run();
  } catch (e) {
    if (e instanceof nav.Redirect) return e.url;
    throw e;
  }
  throw new Error("expected a redirect");
}

const errorOf = (url: string) => new URL(url, "https://huddle.test").searchParams.get("error");

/** A one-page PDF whose page shows `text`. */
function pdfWith(text: string): string {
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return out; // ASCII only, so string offsets are byte offsets
}

beforeAll(async () => {
  await useTestDb();
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" };
  setAgentKeysForTests(createLocalJWKSet({ keys: [jwk] }), ISSUER);
  sign = (claims) => new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(ISSUER).setIssuedAt().setExpirationTime("10m").sign(privateKey);

  [ana, ben, eve] = await Promise.all(["Ana", "Ben", "Eve"].map(makePerson));
  projectId = await createProject(ana.human, "Transit study");
  await acceptInvite(ben.human, await createInvite(ana.human, projectId));
  const members = (await getProject(ana.human, projectId)).members;
  anaMember = members.find((m) => m.name === "Ana")!.id;
  benMember = members.find((m) => m.name === "Ben")!.id;
});

afterAll(async () => {
  delete process.env.HUDDLE_DEV_USER_ID;
  await closeDb();
  await superuser.end();
});

describe("a new project", () => {
  it("is being set up until a plan is confirmed", async () => {
    const view = await getProject(ana.human, projectId);
    expect(view.setting_up).toBe(true);
    expect(view.context).toEqual([]);
    expect(view.plan_drafts).toEqual([]);
  });
});

describe("course requirements and context", () => {
  it("takes pasted text, a text file and a PDF, keeping only the text", async () => {
    expect(await as(ana, () => addContextAction(form({
      project_id: projectId, title: "Assignment page", content: "Compare weekday and weekend ridership.",
    })))).toBe(`/p/${projectId}#context`);
    await as(ben, () => addContextAction(form({
      project_id: projectId, title: "", content: "",
      file: new File(["# Rubric\nClarity 40%\nEvidence 60%"], "rubric.md", { type: "text/markdown" }),
    })));
    await as(ana, () => addContextAction(form({
      project_id: projectId, title: "Syllabus", content: "",
      file: new File([pdfWith("AI use must be disclosed")], "syllabus.pdf", { type: "application/pdf" }),
    })));

    const items = await listContext(ben.human, projectId, { content: true });
    expect(items.map((c) => [c.title, c.source, c.file_name])).toEqual([
      ["Assignment page", "text", null], ["rubric.md", "file", "rubric.md"], ["Syllabus", "file", "syllabus.pdf"],
    ]);
    expect(items[1].content).toContain("Evidence 60%");
    expect(items[2].content).toContain("AI use must be disclosed");
    expect((await getProject(ben.human, projectId)).context).toHaveLength(3);
  });

  it("explains files it can't read and empty or doubled input", async () => {
    const docx = await as(ana, () => addContextAction(form({
      project_id: projectId, title: "Brief", content: "",
      file: new File(["PK..."], "brief.docx", { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }),
    })));
    expect(errorOf(docx)).toContain("export as PDF");
    expect(errorOf(await as(ana, () => addContextAction(form({ project_id: projectId, title: "x", content: " " })))))
      .toContain("Paste some text or choose a file");
    const both = await as(ana, () => addContextAction(form({
      project_id: projectId, title: "x", content: "text", file: new File(["more"], "a.txt", { type: "text/plain" }),
    })));
    expect(errorOf(both)).toContain("not both");
  });

  it("is read by agents but added only by people, and only by members", async () => {
    const { isError, value } = await tool(ben, "get_project_context", { project_id: projectId });
    expect(isError).toBe(false);
    expect(value.map((c: { title: string }) => c.title)).toContain("Assignment page");
    expect(value[0].content).toBe("Compare weekday and weekend ridership.");

    await expect(addContext(ana.agent, projectId, { title: "x", content: "y" })).rejects.toMatchObject({ code: "forbidden" });
    await expect(withActor(ana.agent, (tx) => tx`
      insert into project_context (project_id, title, source, content, added_by, added_via)
      values (${projectId}, 'x', 'text', 'y', ${anaMember}, 'agent')`)).rejects.toMatchObject({ code: "forbidden" });
    expect(errorOf(await as(eve, () => addContextAction(form({ project_id: projectId, title: "x", content: "y" })))))
      .toBe("You are not a member of this project.");
    expect((await tool(eve, "get_project_context", { project_id: projectId })).value.error).toBe("not_member");
  });

  it("can be removed by a member, which hides it from agents", async () => {
    const [first] = await listContext(ana.human, projectId);
    await as(ben, () => removeContextAction(form({ project_id: projectId, context_id: first.id })));
    expect((await listContext(ana.human, projectId)).map((c) => c.title)).not.toContain("Assignment page");
    expect(errorOf(await as(ben, () => removeContextAction(form({ project_id: projectId, context_id: first.id })))))
      .toContain("already removed");
  });
});

describe("preferences", () => {
  it("are saved by each person and shown to teammates and agents", async () => {
    expect(await as(ana, () => savePreferencesAction(form({
      project_id: projectId, more_of: "writing", less_of: "coding", notes: "Busy until Thursday",
    })))).toBe(`/p/${projectId}#preferences`);
    await savePreferences(ben.human, projectId, { moreOf: "data analysis", lessOf: "", notes: "" });

    const { value } = await tool(ben, "get_project", { project_id: projectId });
    const ana_ = value.members.find((m: { name: string }) => m.name === "Ana");
    expect(ana_).toMatchObject({ prefers_more_of: "writing", prefers_less_of: "coding", preference_notes: "Busy until Thursday" });

    await savePreferences(ana.human, projectId, { moreOf: "writing and editing", lessOf: "coding", notes: "" });
    expect((await getProject(ben.human, projectId)).members.find((m) => m.name === "Ana")!.prefers_more_of).toBe("writing and editing");
  });

  it("can't be changed by an agent or by a teammate", async () => {
    await expect(savePreferences(ana.agent, projectId, { moreOf: "nothing", lessOf: "", notes: "" })).rejects.toMatchObject({ code: "forbidden" });
    await expect(withActor(ana.agent, (tx) => tx`update member_preferences set more_of = 'nothing' where member_id = ${anaMember}`))
      .resolves.toHaveLength(0);
    const hijack = await withActor(ben.human, (tx) => tx`update member_preferences set more_of = 'all of it' where member_id = ${anaMember} returning member_id`);
    expect(hijack).toHaveLength(0);
    expect(errorOf(await as(ana, () => savePreferencesAction(form({ project_id: projectId, more_of: "x".repeat(501), less_of: "", notes: "" })))))
      .toContain("under 500");
  });
});

describe("an agent drafts the plan", () => {
  let draft: number;

  it("adds a draft without changing the current plan", async () => {
    const { isError, value } = await tool(ben, "draft_plan", {
      project_id: projectId, body_md: "## Goal\nCompare ridership\n\n## Who does what\n- Ana writes", summary: "From the brief and rubric",
    });
    expect(isError).toBe(false);
    expect(value.status).toBe("draft");
    draft = value.draft_version;

    const view = await getProject(ana.human, projectId);
    expect(view.plan.version).toBe(1);
    expect(view.setting_up).toBe(true);
    expect(view.plan_drafts[0]).toMatchObject({ version: draft, author: "Ben", authored_via: "agent", change_summary: "From the brief and rubric" });
  });

  it("refuses a read-only agent", async () => {
    await saveAgentProfile(ana.human, { name: "Ana's Claude", about: "", mode: "read_only" });
    const { isError, value } = await tool(ana, "draft_plan", { project_id: projectId, body_md: "## Mine" });
    expect(isError).toBe(true);
    expect(value.message).toContain("Read-only");
    await expect(withActor(ana.agent, (tx) => tx`select draft_plan(${projectId}, 'x', 'y')`)).rejects.toMatchObject({ code: "forbidden" });
    await saveAgentProfile(ana.human, { name: "Ana's Claude", about: "", mode: "active" });
  });

  it("can't be confirmed by an agent", async () => {
    await expect(withActor(ben.agent, (tx) => tx`select confirm_plan(${projectId}, ${draft}, 'mine', '')`))
      .rejects.toMatchObject({ code: "forbidden" });
    // Plan versions have no update policy, so a direct update changes nothing.
    await expect(withActor(ben.agent, (tx) => tx`update plan_versions set status = 'approved' where project_id = ${projectId} and version = ${draft} returning id`))
      .resolves.toHaveLength(0);
  });

  it("becomes the plan, as edited, when a person confirms it, and the project starts", async () => {
    const edited = "## Goal\nCompare weekday and weekend ridership\n\n## Who does what\n- Ana writes\n- Ben analyses";
    expect(await as(ana, () => confirmPlanAction(form({ project_id: projectId, draft: String(draft), body: edited, summary: "" }))))
      .toBe(`/p/${projectId}#plan`);
    const view = await getProject(ben.human, projectId);
    expect(view.setting_up).toBe(false);
    expect(view.plan).toMatchObject({ version: draft + 1, body_md: edited, change_summary: `Confirmed draft v${draft}` });
    expect(view.plan_drafts).toEqual([]);
    const [kept] = await withActor(ana.human, (tx) => tx`select status, authored_via from plan_versions where project_id = ${projectId} and version = ${draft}`);
    expect(kept).toEqual({ status: "superseded", authored_via: "agent" });

    const again = await as(ben, () => confirmPlanAction(form({ project_id: projectId, draft: String(draft), body: "late", summary: "" })));
    expect(errorOf(again)).toContain("already confirmed or discarded");
  });

  it("can be discarded", async () => {
    const { value } = await draftPlan(ben.agent, { project_id: projectId, body_md: "## Something else" }).then((v) => ({ value: v }));
    expect(await as(ben, () => discardPlanDraftAction(form({ project_id: projectId, draft: String(value.draft_version) }))))
      .toBe(`/p/${projectId}#plan`);
    const view = await getProject(ana.human, projectId);
    expect(view.plan_drafts).toEqual([]);
    expect(view.plan.body_md).toContain("Ben analyses");
  });

  it("isn't needed: saving the plan by hand also starts a project", async () => {
    const other = await createProject(ana.human, "Hand-written");
    expect((await getProject(ana.human, other)).setting_up).toBe(true);
    await savePlan(ana.human, other, "## Goal\nOurs", "Wrote it ourselves");
    expect((await getProject(ana.human, other)).setting_up).toBe(false);
  });
});

describe("an agent suggests who does what", () => {
  let ids: string[];

  it("adds suggestions that wait for people", async () => {
    const { isError, value } = await tool(ben, "suggest_tasks", {
      project_id: projectId,
      tasks: [
        { title: "Write the report", owner_member_id: anaMember, description: "Ana prefers writing." },
        { title: "Analyse ridership data", owner_member_id: benMember },
        { title: "Make slides" },
      ],
    });
    expect(isError).toBe(false);
    ids = value.task_ids;
    const tasks = (await getProject(ana.human, projectId)).tasks;
    expect(tasks.filter((t) => t.suggestion).map((t) => [t.title, t.owner_name, t.state, t.created_by])).toEqual([
      ["Write the report", "Ana", "proposed", "Ben"],
      ["Analyse ridership data", "Ben", "proposed", "Ben"],
      ["Make slides", null, "proposed", "Ben"],
    ]);
  });

  it("refuses owners from outside the project and tasks an agent tries to accept itself", async () => {
    const outsider = (await getProject(eve.human, await createProject(eve.human, "Eve's"))).my_member_id;
    const { value } = await tool(ben, "suggest_tasks", { project_id: projectId, tasks: [{ title: "x", owner_member_id: outsider }] });
    expect(value.error).toBe("invalid");
    await expect(withActor(ben.agent, (tx) => tx`
      insert into tasks (project_id, title, owner_member_id, state, plan_version, created_by_member, created_via)
      values (${projectId}, 'Sneaky', ${benMember}, 'accepted', 1, ${benMember}, 'agent')`)).rejects.toMatchObject({ code: "forbidden" });
    await expect(suggestTasks(ben.human, { project_id: projectId, tasks: [{ title: "x" }] })).rejects.toMatchObject({ code: "forbidden" });
  });

  it("are accepted or declined only by the person they're for, or anyone when unassigned (free-play F1)", async () => {
    const [report, analysis, slides] = ids;
    const f = form({ project_id: projectId });
    for (const id of ids) f.append("task_id", id);
    // Ben leaves Ana's task alone, accepts his own as edited and declines the unassigned one.
    f.set(`choice:${report}`, "later"); f.set(`title:${report}`, "Write the report"); f.set(`owner:${report}`, anaMember); f.set(`description:${report}`, "");
    f.set(`choice:${analysis}`, "accept"); f.set(`title:${analysis}`, "Analyse ridership data by route"); f.set(`owner:${analysis}`, benMember); f.set(`description:${analysis}`, "Line one\nLine two");
    f.set(`choice:${slides}`, "decline"); f.set(`title:${slides}`, "Make slides"); f.set(`owner:${slides}`, ""); f.set(`description:${slides}`, "");
    expect(await as(ben, () => reviewSuggestedTasksAction(f))).toBe(`/p/${projectId}#tasks`);

    let tasks = (await getProject(ana.human, projectId)).tasks;
    expect(tasks.map((t) => [t.title, t.owner_name, t.state, t.suggestion])).toEqual([
      ["Write the report", "Ana", "proposed", true],
      ["Analyse ridership data by route", "Ben", "accepted", false],
      ["Make slides", null, "declined", false],
    ]);
    expect(tasks[1].description_md).toBe("Line one\nLine two");

    // Ben can't accept or decline Ana's suggestion, even by making himself the owner.
    f.set(`choice:${report}`, "accept");
    expect(errorOf(await as(ben, () => reviewSuggestedTasksAction(f)))).toContain("only Ana can accept or decline it");
    await expect(reviewSuggestedTasks(ben.human, projectId, [{ taskId: report, keep: true, title: "Mine now", description: "", ownerMemberId: benMember }]))
      .rejects.toMatchObject({ code: "forbidden" });
    await expect(reviewSuggestedTasks(ben.human, projectId, [{ taskId: report, keep: false, title: "", description: "" }]))
      .rejects.toMatchObject({ code: "forbidden" });
    await expect(answerMyTask(ben.human, report, true)).rejects.toMatchObject({ code: "forbidden" });
    expect((await getProject(ana.human, projectId)).tasks[0]).toMatchObject({ state: "proposed", suggestion: true });

    // Saving with nothing chosen changes nothing and says so.
    const empty = form({ project_id: projectId, task_id: report, [`choice:${report}`]: "later" });
    expect(errorOf(await as(ana, () => reviewSuggestedTasksAction(empty)))).toContain("Choose Accept or Decline");

    // Ana accepts hers from For you.
    expect((await forYou(ana.human, projectId, null)).tasks).toEqual([{ id: report, title: "Write the report", state: "proposed" }]);
    expect(await as(ana, () => answerMyTaskAction(form({ project_id: projectId, task_id: report, choice: "accept" })))).toBe(`/p/${projectId}#tasks`);
    tasks = (await getProject(ana.human, projectId)).tasks;
    expect(tasks[0]).toMatchObject({ state: "accepted", suggestion: false });
    expect(errorOf(await as(ana, () => answerMyTaskAction(form({ project_id: projectId, task_id: report, choice: "decline" })))))
      .toContain("already accepted or declined");
    expect(errorOf(await as(ben, () => reviewSuggestedTasksAction(f)))).toContain("at the same time");
  });

  it("passed to a teammate, stay a suggestion that the teammate accepts or declines", async () => {
    const { value } = await tool(ben, "suggest_tasks", { project_id: projectId, tasks: [{ title: "Make the poster" }] });
    const [poster] = value.task_ids;
    expect(await reviewSuggestedTasks(ben.human, projectId, [{ taskId: poster, keep: true, title: "Make the poster", description: "A3", ownerMemberId: anaMember }]))
      .toEqual({ accepted: 0, declined: 0, passed: 1 });
    const task = (await getProject(ben.human, projectId)).tasks.find((t) => t.id === poster)!;
    expect(task).toMatchObject({ owner_name: "Ana", state: "proposed", suggestion: true, description_md: "A3" });
    await expect(answerMyTask(ben.human, poster, false)).rejects.toMatchObject({ code: "forbidden" });
    await answerMyTask(ana.human, poster, false);
    expect((await getProject(ben.human, projectId)).tasks.find((t) => t.id === poster)).toMatchObject({ state: "declined", suggestion: false });
  });
});
