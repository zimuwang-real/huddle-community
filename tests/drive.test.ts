// Putting big files in the person's Google Drive, against a fake Google: the
// permission popup, the project folder, the upload, conversion and sharing.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { googleTypeFor, isOfficeFile, putInDrive, resetDriveForTests, type DriveTarget } from "@/lib/drive";

const target: DriveTarget = {
  clientId: "client.apps.googleusercontent.com", projectId: "11111111-1111-1111-1111-111111111111",
  projectTitle: "Essay", me: "ana@example.org", teammates: ["ben@example.org", "cy@example.org", "ben@example.org", "ana@example.org"],
};
const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const MB = 1024 * 1024;

type Call = { method: string; url: string; headers: Record<string, string>; body: unknown };
let calls: Call[];
let tokenRequests: number;
let tokenReply: () => { response?: Record<string, unknown>; error?: string };
let folders: string[];
let fail: Partial<Record<"upload" | "share" | "folder", { status: number; body: unknown }>>;

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

beforeEach(() => {
  resetDriveForTests();
  calls = [];
  tokenRequests = 0;
  tokenReply = () => ({ response: { access_token: "tok", expires_in: 3600, scope: "https://www.googleapis.com/auth/drive.file" } });
  folders = [];
  fail = {};

  vi.stubGlobal("window", {
    google: { accounts: { oauth2: {
      initTokenClient: (config: { login_hint?: string; callback: (r: unknown) => void; error_callback: (e: unknown) => void }) => ({
        requestAccessToken() {
          tokenRequests++;
          expect(config.login_hint).toBe("ana@example.org");
          const r = tokenReply();
          if (r.error) config.error_callback({ type: r.error });
          else config.callback(r.response);
        },
      }),
    } } },
  });

  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const headers = Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
    const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
    calls.push({ method: init.method ?? "GET", url, headers, body });
    expect(headers.authorization).toBe("Bearer tok");
    if (url.includes("/drive/v3/files?fields=files(id)")) {
      if (fail.folder) return json(fail.folder.body, fail.folder.status);
      return json({ files: folders.map((id) => ({ id })) });
    }
    if (url.endsWith("/drive/v3/files?fields=id")) {
      folders.push("folder1");
      return json({ id: "folder1" });
    }
    if (url.includes("/upload/drive/v3/files?uploadType=resumable")) {
      if (fail.upload) return json(fail.upload.body, fail.upload.status);
      return json({}, 200, { location: "https://upload.example/session" });
    }
    if (url.includes("/permissions")) {
      if (fail.share && (body as { emailAddress: string }).emailAddress === "cy@example.org") return json(fail.share.body, fail.share.status);
      return json({ id: "perm" });
    }
    throw new Error(`unexpected ${url}`);
  });

  // The bytes go by XMLHttpRequest so the editor can show progress.
  vi.stubGlobal("XMLHttpRequest", class {
    upload: { onprogress?: (e: unknown) => void } = {};
    onload?: () => void;
    status = 0;
    responseText = "";
    private url = "";
    open(_method: string, url: string) { this.url = url; }
    send(file: File) {
      expect(this.url).toBe("https://upload.example/session");
      this.upload.onprogress?.({ lengthComputable: true, loaded: file.size / 2, total: file.size });
      const converted = /\.pptx$/.test(file.name);
      this.status = 200;
      this.responseText = JSON.stringify(converted
        ? { id: "slides1", name: "talk", webViewLink: "https://docs.google.com/presentation/d/slides1/edit?usp=drivesdk" }
        : { id: "file1", name: file.name, webViewLink: "https://drive.google.com/file/d/file1/view?usp=drivesdk" });
      this.onload?.();
    }
  });
});

afterEach(() => vi.unstubAllGlobals());

describe("which files go to Drive", () => {
  it("converts Word, PowerPoint and Excel files, by type or by name, within Google's size limits", () => {
    expect(googleTypeFor({ name: "talk.pptx", type: PPTX, size: MB })).toBe("application/vnd.google-apps.presentation");
    expect(googleTypeFor({ name: "essay.docx", type: "", size: MB })).toBe("application/vnd.google-apps.document");
    expect(googleTypeFor({ name: "data.XLSX", type: "", size: MB })).toBe("application/vnd.google-apps.spreadsheet");
    expect(googleTypeFor({ name: "huge.docx", type: "", size: 60 * MB })).toBeNull();
    expect(googleTypeFor({ name: "video.mp4", type: "video/mp4", size: MB })).toBeNull();
    expect(isOfficeFile({ name: "huge.docx", type: "" })).toBe(true);
    expect(isOfficeFile({ name: "notes.pdf", type: "application/pdf" })).toBe(false);
  });
});

describe("putting a file in Drive", () => {
  it("makes the project folder, converts a PowerPoint to Slides and shares it with teammates as editors", async () => {
    const progress: number[] = [];
    const out = await putInDrive(target, new File(["x".repeat(100)], "talk.pptx", { type: PPTX }), (p) => progress.push(p));

    expect(out).toEqual({ url: "https://docs.google.com/presentation/d/slides1/edit?usp=drivesdk", name: "talk", notShared: [] });
    expect(progress).toEqual([0.5]);
    const folder = calls.find((c) => c.url.endsWith("files?fields=id"))!;
    expect(folder.body).toEqual({ name: "Huddle – Essay", mimeType: "application/vnd.google-apps.folder", appProperties: { huddleProject: target.projectId } });
    const start = calls.find((c) => c.url.includes("uploadType=resumable"))!;
    expect(start.body).toEqual({ name: "talk", parents: ["folder1"], mimeType: "application/vnd.google-apps.presentation" });
    expect(start.headers["x-upload-content-type"]).toBe(PPTX);
    expect(start.headers["x-upload-content-length"]).toBe("100");

    const shares = calls.filter((c) => c.url.includes("/permissions"));
    expect(shares.map((c) => c.body)).toEqual([
      { type: "user", role: "writer", emailAddress: "ben@example.org" },
      { type: "user", role: "writer", emailAddress: "cy@example.org" },
    ]);
    expect(shares.every((c) => c.url.includes("sendNotificationEmail=false"))).toBe(true);
  });

  it("reuses the folder and the permission, and keeps other files as they are", async () => {
    await putInDrive(target, new File(["a"], "one.mp4", { type: "video/mp4" }));
    calls = [];
    const out = await putInDrive(target, new File(["b"], "two.mp4", { type: "video/mp4" }));

    expect(tokenRequests).toBe(1);
    expect(calls.some((c) => c.url.endsWith("files?fields=id"))).toBe(false);
    const start = calls.find((c) => c.url.includes("uploadType=resumable"))!;
    expect(start.body).toEqual({ name: "two.mp4", parents: ["folder1"] });
    expect(start.headers["x-upload-content-type"]).toBe("video/mp4");
    expect(out.url).toBe("https://drive.google.com/file/d/file1/view?usp=drivesdk");
  });

  it("still adds the file when one teammate can't be shared with, and names them", async () => {
    fail.share = { status: 400, body: { error: { message: "no Google account" } } };
    const out = await putInDrive(target, new File(["a"], "clip.mp4", { type: "video/mp4" }));
    expect(out.notShared).toEqual(["cy@example.org"]);
  });

  it("explains each way it can fail", async () => {
    const file = new File(["a"], "clip.mp4", { type: "video/mp4" });

    tokenReply = () => ({ error: "popup_failed_to_open" });
    await expect(putInDrive(target, file)).rejects.toThrow(/blocked Google's window/);
    tokenReply = () => ({ error: "popup_closed" });
    await expect(putInDrive(target, file)).rejects.toThrow(/window was closed/);
    tokenReply = () => ({ response: { access_token: "tok", scope: "openid" } });
    await expect(putInDrive(target, file)).rejects.toThrow(/Google Drive box ticked/);

    tokenReply = () => ({ response: { access_token: "tok", expires_in: 3600, scope: "https://www.googleapis.com/auth/drive.file" } });
    fail.folder = { status: 403, body: { error: { message: "Google Drive API has not been used in project 1 before or it is disabled.", errors: [{ reason: "accessNotConfigured" }] } } };
    await expect(putInDrive(target, file)).rejects.toThrow(/isn't turned on for Huddle yet/);
    fail.folder = undefined;

    fail.upload = { status: 403, body: { error: { message: "The user's Drive storage quota has been exceeded.", errors: [{ reason: "storageQuotaExceeded" }] } } };
    await expect(putInDrive(target, file)).rejects.toThrow(/Drive is full/);

    fail.upload = { status: 401, body: { error: { message: "Invalid Credentials" } } };
    await expect(putInDrive(target, file)).rejects.toThrow(/permission ran out/);
    const before = tokenRequests;
    fail.upload = undefined;
    await putInDrive(target, file);
    expect(tokenRequests).toBe(before + 1); // an expired permission is asked for again
  });
});
