import { randomUUID } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import ContextPage from "@/app/p/[id]/context/[item]/page";
import { closeDb } from "@/lib/db";
import { acceptInvite, createInvite, createProject } from "@/services/projects";
import { addContext, getContextItem, removeContext } from "@/services/setup";
import { makePerson, superuser, useTestDb, type Person } from "./helpers";

const { preferences } = vi.hoisted(() => ({ preferences: new Map<string, { value: string }>() }));
vi.mock("next/headers", () => ({ cookies: async () => preferences }));
vi.mock("next/navigation", () => ({
  notFound: () => { throw new Error("404"); },
  redirect: (url: string) => { throw new Error(url); },
}));
vi.mock("@/lib/supabase/server", () => ({
  supabaseServer: async () => ({ auth: { getClaims: async () => ({ data: null }) } }),
}));

let ana: Person, ben: Person, eve: Person;
let project: string;

beforeAll(async () => {
  await useTestDb();
  [ana, ben, eve] = await Promise.all(["Ana", "Ben", "Eve"].map(makePerson));
  project = await createProject(ana.human, "Transit study");
  await acceptInvite(ben.human, await createInvite(ana.human, project));
});

afterAll(async () => {
  delete process.env.HUDDLE_DEV_USER_ID;
  await closeDb();
  await superuser.end();
});

function read(person: Person | null, id: string, item: string) {
  if (person) process.env.HUDDLE_DEV_USER_ID = person.human.userId;
  else delete process.env.HUDDLE_DEV_USER_ID;
  return ContextPage({ params: Promise.resolve({ id, item }) });
}

it("lets a teammate read pasted text as plain text and return to the project", async () => {
  const content = "Weekdays only.\n<script>hello</script>";
  const item = await addContext(ana.human, project, { title: "Research brief", content });
  const html = renderToStaticMarkup(await read(ben, project, item));
  expect(html).toContain("Research brief");
  expect(html).toContain("Added by Ana");
  expect(html).toContain("Weekdays only.\n&lt;script&gt;hello&lt;/script&gt;");
  expect(html).toContain(`href="/p/${project}#context"`);
  await expect(read(null, project, item)).rejects.toThrow(`/login?next=${encodeURIComponent(`/p/${project}/context/${item}`)}`);
});

it("localizes course controls without rewriting the material", async () => {
  const item = await addContext(ana.human, project, { title: "Course brief", content: "Cite your sources." });
  try {
    preferences.set("huddle_language", { value: "zh" });
    const html = renderToStaticMarkup(await read(ben, project, item));
    expect(html).toContain("返回项目");
    expect(html).toContain("Course brief");
    expect(html).toContain("Cite your sources.");
    preferences.set("huddle_language", { value: "unknown" });
    expect(renderToStaticMarkup(await read(ben, project, item))).toContain("Back to project");
  } finally {
    preferences.clear();
  }
});

it("shows an upload's extracted text and filename until the item is removed", async () => {
  const item = await addContext(ben.human, project, { title: "Rubric", fileName: "marks.pdf", content: "Include sources." });
  const html = renderToStaticMarkup(await read(ana, project, item));
  expect(html).toContain("marks.pdf");
  expect(html).toContain("Include sources.");
  await removeContext(ana.human, item);
  await expect(read(ben, project, item)).rejects.toThrow("404");
});

it("hides other projects' items, even from members of both projects", async () => {
  const item = await addContext(ana.human, project, { title: "Notes", content: "Route 23" });
  const other = await createProject(ana.human, "Another study");
  await expect(read(ana, other, item)).rejects.toThrow("404");
  await expect(read(eve, project, item)).rejects.toThrow("404");
  await expect(getContextItem(eve.human, project, item)).resolves.toBeNull();
  await expect(read(ana, project, randomUUID())).rejects.toThrow("404");
  await expect(read(ana, project, "bad-id")).rejects.toThrow("404");
});
