import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testMode, testUser, testUserId, upsertTestUser } from "@/lib/testmode";
import { env } from "@/lib/env";
import { GET, POST, PUT } from "@/app/fake-google/[...path]/route";
import { TEST_URL, useTestDb } from "./helpers";

const local = { HUDDLE_TEST_MODE: "1", DATABASE_URL: "postgresql://postgres@127.0.0.1:5432/x", SITE_URL: "http://localhost:3100" };

describe("test mode lock", () => {
  it("is on only with the setting, a local database and a local site", () => {
    expect(testMode(local)).toBe(true);
    expect(testMode({ ...local, HUDDLE_TEST_MODE: undefined })).toBe(false);
    expect(testMode({ ...local, HUDDLE_TEST_MODE: "true" })).toBe(false);
  });

  it("is off for the shared Supabase database, a public site, or on Vercel", () => {
    expect(testMode({ ...local, DATABASE_URL: "postgresql://example@db.example.org:6543/postgres" })).toBe(false);
    expect(testMode({ ...local, SITE_URL: "https://huddle.example.org" })).toBe(false);
    expect(testMode({ ...local, VERCEL: "1" })).toBe(false);
    expect(testMode({ ...local, DATABASE_URL: "not a url" })).toBe(false);
  });

  it("gives the same made-up person the same id", () => {
    expect(testUserId("Ana@Example.com ")).toBe(testUserId("ana@example.com"));
    expect(testUserId("ana@example.com")).not.toBe(testUserId("ben@example.com"));
    expect(testUserId("ana@example.com")).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

describe("fake Google", () => {
  const saved = { ...process.env };
  const ctx = (path: string) => ({ params: Promise.resolve({ path: path.split("/") }) });
  const auth = (email: string) => ({ authorization: `Bearer fake.${encodeURIComponent(email)}` });

  beforeAll(async () => {
    await useTestDb();
    process.env.SITE_URL = "http://localhost:3100";
    process.env.DATABASE_URL = TEST_URL.replace("localhost", "127.0.0.1");
    process.env.HUDDLE_TEST_MODE = "1";
    process.env.HUDDLE_FAKE_GOOGLE_DIR = mkdtempSync(join(tmpdir(), "fake-google-test-"));
  });
  afterAll(() => { process.env = saved; });

  it("signs in made-up people without Google", async () => {
    const id = await upsertTestUser("zed@example.com", "Zed Test");
    expect(await testUser(id)).toEqual({ id, name: "Zed Test", email: "zed@example.com" });
    expect(await testUser("not-an-id")).toBeNull();
  });

  it("gives the Drive code a token script and fake addresses", async () => {
    const res = await GET(new Request("http://localhost:3100/fake-google/gsi/client"), ctx("gsi/client"));
    expect(await res.text()).toContain("initTokenClient");
    expect(env.fakeGoogleBase).toBe("http://localhost:3100/fake-google");
    expect(env.googleClientId).toBeTruthy();
  });

  it("makes a folder, takes an upload and records who it was shared with", async () => {
    const base = "http://localhost:3100/fake-google";
    const folder = await (await POST(new Request(`${base}/drive/v3/files?fields=id`, {
      method: "POST", headers: auth("ana@example.com"),
      body: JSON.stringify({ name: "Huddle – P", mimeType: "application/vnd.google-apps.folder", appProperties: { huddleProject: "p1" } }),
    }), ctx("drive/v3/files"))).json();
    const q = "appProperties has { key='huddleProject' and value='p1' }";
    const found = await (await GET(new Request(`${base}/drive/v3/files?q=${encodeURIComponent(q)}`, { headers: auth("ana@example.com") }), ctx("drive/v3/files"))).json();
    expect(found.files).toEqual([{ id: folder.id }]);
    const other = await (await GET(new Request(`${base}/drive/v3/files?q=${encodeURIComponent(q)}`, { headers: auth("ben@example.com") }), ctx("drive/v3/files"))).json();
    expect(other.files).toEqual([]);

    const start = await POST(new Request(`${base}/upload/drive/v3/files`, {
      method: "POST", headers: { ...auth("ana@example.com"), "x-upload-content-type": "application/vnd.ms-powerpoint" },
      body: JSON.stringify({ name: "slides", parents: [folder.id], mimeType: "application/vnd.google-apps.presentation" }),
    }), ctx("upload/drive/v3/files"));
    const session = start.headers.get("location")!;
    expect(session).toContain(`${base}/upload/drive/v3/files?upload_id=`);
    const made = await (await PUT(new Request(session, { method: "PUT", body: new Uint8Array(1234) }), ctx("upload/drive/v3/files"))).json();
    expect(made.webViewLink).toBe(`${base}/files/${made.id}`);

    const share = await POST(new Request(`${base}/drive/v3/files/${made.id}/permissions`, {
      method: "POST", headers: auth("ana@example.com"), body: JSON.stringify({ type: "user", role: "writer", emailAddress: "ben@example.com" }),
    }), ctx(`drive/v3/files/${made.id}/permissions`));
    expect(share.status).toBe(200);

    const state = await (await GET(new Request(`${base}/state`), ctx("state"))).json();
    const file = state.files.find((f: { id: string }) => f.id === made.id);
    expect(file).toMatchObject({ name: "slides", mimeType: "application/vnd.google-apps.presentation", owner: "ana@example.com",
      size: 1234, parents: [folder.id], sharedWith: [{ email: "ben@example.com", role: "writer" }] });
  });

  it("refuses calls without a fake token", async () => {
    const res = await POST(new Request("http://localhost:3100/fake-google/drive/v3/files", { method: "POST", body: "{}" }), ctx("drive/v3/files"));
    expect(res.status).toBe(401);
  });

  it("doesn't exist outside test mode", async () => {
    process.env.HUDDLE_TEST_MODE = "0";
    const res = await GET(new Request("http://localhost:3100/fake-google/gsi/client"), ctx("gsi/client"));
    expect(res.status).toBe(404);
    expect(env.fakeGoogleBase).toBeUndefined();
    process.env.HUDDLE_TEST_MODE = "1";
  });
});
