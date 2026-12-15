import { env } from "@/lib/env";
import { allItems, findFolders, getItem, newId, ownerOf, saveItem, saveSession, takeSession, type FakeItem } from "@/lib/fake-drive";
import { testMode } from "@/lib/testmode";

/**
 * A fake Google (test mode only): the sign-in script and the Drive calls that
 * lib/drive.ts makes, answered from this computer. Everywhere else: 404.
 *
 *   GET  /fake-google/gsi/client                    Google's token script, granting drive.file at once
 *   GET  /fake-google/drive/v3/files?q=…            find the project's folder
 *   POST /fake-google/drive/v3/files                make a folder
 *   POST /fake-google/upload/drive/v3/files         start an upload (Location: the upload address)
 *   PUT  /fake-google/upload/drive/v3/files?upload_id=…  the bytes
 *   POST /fake-google/drive/v3/files/<id>/permissions    share with a teammate
 *   GET  /fake-google/files/<id>                    the file's page (its webViewLink)
 *   GET  /fake-google/state                         everything, for test checks
 */
type Ctx = { params: Promise<{ path: string[] }> };

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const gone = () => new Response("Not found", { status: 404 });
const unauthorized = () => json({ error: { code: 401, message: "Invalid fake token", status: "UNAUTHENTICATED" } }, 401);
const base = () => `${env.siteUrl}/fake-google`;
const view = (i: FakeItem) => ({ id: i.id, name: i.name, mimeType: i.mimeType, webViewLink: `${base()}/files/${i.id}` });

const GSI = `// Fake Google Identity Services (Huddle test mode).
window.google = window.google || {};
window.google.accounts = window.google.accounts || {};
window.google.accounts.oauth2 = {
  initTokenClient: function (c) {
    return { requestAccessToken: function () {
      setTimeout(function () {
        c.callback({ access_token: "fake." + encodeURIComponent(c.login_hint || "someone@example.com"), expires_in: 3600, scope: c.scope });
      }, 30);
    } };
  },
};
`;

export async function GET(req: Request, { params }: Ctx) {
  if (!testMode()) return gone();
  const path = (await params).path.join("/");
  const url = new URL(req.url);
  if (path === "gsi/client") return new Response(GSI, { headers: { "content-type": "text/javascript" } });
  if (path === "state") return json({ files: allItems() });

  const page = path.match(/^files\/([\w-]+)$/);
  if (page) {
    const i = getItem(page[1]);
    if (!i) return gone();
    const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
    return new Response(`<!doctype html><meta charset="utf-8"><title>${esc(i.name)} – Fake Drive</title>
<body style="font:15px system-ui;margin:40px;max-width:640px">
<p style="color:#b45309">Local file · Stored on this computer</p><h1>${esc(i.name)}</h1>
<p>${esc(i.mimeType)} · ${i.size} bytes · owner ${esc(i.owner)}</p>
<p>Shared with: ${i.sharedWith.map((s) => esc(`${s.email} (${s.role})`)).join(", ") || "nobody"}</p></body>`,
    { headers: { "content-type": "text/html; charset=utf-8" } });
  }

  const owner = ownerOf(req.headers.get("authorization"));
  if (!owner) return unauthorized();
  if (path === "drive/v3/files") return json({ files: findFolders(owner, url.searchParams.get("q") ?? "").map((f) => ({ id: f.id })) });
  const meta = path.match(/^drive\/v3\/files\/([\w-]+)$/);
  if (meta) {
    const i = getItem(meta[1]);
    return i && (i.owner === owner || i.sharedWith.some((s) => s.email === owner)) ? json(view(i)) : json({ error: { code: 404, message: "File not found" } }, 404);
  }
  return gone();
}

export async function POST(req: Request, { params }: Ctx) {
  if (!testMode()) return gone();
  const path = (await params).path.join("/");
  const owner = ownerOf(req.headers.get("authorization"));
  if (!owner) return unauthorized();
  const body = await req.json().catch(() => ({}));

  if (path === "drive/v3/files") {
    const item: FakeItem = {
      id: newId(), name: String(body.name ?? "Untitled"), mimeType: String(body.mimeType ?? "application/octet-stream"),
      owner, parents: body.parents ?? [], appProperties: body.appProperties ?? {}, size: 0, sharedWith: [], createdAt: new Date().toISOString(),
    };
    saveItem(item);
    return json({ id: item.id });
  }
  if (path === "upload/drive/v3/files") {
    const id = newId();
    const uploadType = req.headers.get("x-upload-content-type") ?? "application/octet-stream";
    saveSession(id, {
      name: String(body.name ?? "Untitled"), mimeType: String(body.mimeType ?? uploadType), owner,
      parents: body.parents ?? [], appProperties: body.appProperties ?? {}, uploadType,
    });
    return new Response(null, { status: 200, headers: { location: `${base()}/upload/drive/v3/files?upload_id=${id}` } });
  }
  const share = path.match(/^drive\/v3\/files\/([\w-]+)\/permissions$/);
  if (share) {
    const i = getItem(share[1]);
    if (!i || i.owner !== owner) return json({ error: { code: 404, message: "File not found" } }, 404);
    const email = String(body.emailAddress ?? "");
    if (!/^[^@\s]+@[^@\s]+$/.test(email)) return json({ error: { code: 400, message: "Bad email" } }, 400);
    i.sharedWith = [...i.sharedWith.filter((s) => s.email !== email), { email, role: String(body.role ?? "reader") }];
    saveItem(i);
    return json({ id: newId() });
  }
  return gone();
}

export async function PUT(req: Request, { params }: Ctx) {
  if (!testMode()) return gone();
  const path = (await params).path.join("/");
  const id = new URL(req.url).searchParams.get("upload_id") ?? "";
  if (path !== "upload/drive/v3/files") return gone();
  const session = takeSession(id);
  if (!session) return json({ error: { code: 404, message: "Upload session not found" } }, 404);
  const size = (await req.arrayBuffer()).byteLength;
  const item: FakeItem = { ...session, id, size, sharedWith: [], createdAt: new Date().toISOString() };
  saveItem(item);
  return json(view(item));
}
