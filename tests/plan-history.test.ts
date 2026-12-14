// The plan's history: every version stays readable, and any earlier one can be made the plan again.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb } from "@/lib/db";
import { acceptInvite, createInvite, createProject, getProject, planHistory, planVersion, restorePlanVersion, savePlan } from "@/services/projects";
import { draftPlan } from "@/services/setup";
import { makePerson, superuser, useTestDb, type Person } from "./helpers";

let ana: Person, ben: Person, eve: Person;
let projectId: string;

beforeAll(async () => {
  await useTestDb();
  [ana, ben, eve] = await Promise.all(["Ana", "Ben", "Eve"].map(makePerson));
  projectId = await createProject(ana.human, "History");
  await acceptInvite(ben.human, await createInvite(ana.human, projectId));
});

afterAll(async () => {
  await closeDb();
  await superuser.end();
});

describe("plan history", () => {
  it("lists every version with who made it, newest first, and shows what each changed", async () => {
    await savePlan(ana.human, projectId, "## Goal\nWeekday riders", "Goal");
    await savePlan(ben.human, projectId, "## Goal\nWeekend riders\n## Data\nCity open data", "Weekends");
    await draftPlan(ben.agent, { project_id: projectId, body_md: "## Goal\nAll riders", summary: "Broader" });

    const history = await planHistory(ben.human, projectId);
    expect(history.map((h) => [h.version, h.status, h.author, h.authored_via])).toEqual([
      [4, "draft", "Ben", "agent"], [3, "approved", "Ben", "human"], [2, "superseded", "Ana", "human"], [1, "superseded", "Ana", "human"],
    ]);

    const v3 = await planVersion(ana.human, projectId, 3);
    expect(v3).toMatchObject({ version: 3, status: "approved", change_summary: "Weekends", previous: { version: 2, body_md: "## Goal\nWeekday riders" } });
    // A draft is compared with the plan it was drafted from.
    expect((await planVersion(ana.human, projectId, 4)).previous?.version).toBe(3);
    expect((await planVersion(ana.human, projectId, 1)).previous).toBeNull();
  });

  it("restores an earlier version as a new one, so nothing is lost", async () => {
    const version = await restorePlanVersion(ana.human, projectId, 2);
    expect(version).toBe(5);
    const view = await getProject(ben.human, projectId);
    expect(view.plan).toMatchObject({ version: 5, body_md: "## Goal\nWeekday riders", change_summary: "Restored v2" });
    expect((await planHistory(ana.human, projectId)).map((h) => h.version)).toEqual([5, 4, 3, 2, 1]);
    await expect(restorePlanVersion(ana.human, projectId, 5)).rejects.toMatchObject({ code: "invalid" });
  });

  it("is for members only, and only people restore", async () => {
    await expect(planHistory(eve.human, projectId)).rejects.toMatchObject({ code: "not_member" });
    await expect(planVersion(eve.human, projectId, 1)).rejects.toMatchObject({ code: "not_member" });
    await expect(restorePlanVersion(ben.agent, projectId, 3)).rejects.toMatchObject({ code: "forbidden" });
    await expect(planVersion(ana.human, projectId, 99)).rejects.toMatchObject({ code: "not_found" });
  });
});
