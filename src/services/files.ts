import { withActor, type Actor, type Tx } from "@/lib/db";
import { HuddleError } from "@/lib/errors";
import { fileStore, MAX_SHARED_BYTES, sharingOffMessage, type FileStore, type UploadTarget } from "@/lib/storage";
import { env } from "@/lib/env";
import { assertAgentMayWrite } from "./agents";
import { fileUrl, fileWebUrl, projectWebUrl } from "./attachments";

/**
 * Shared files (migration 0019): people and agents add files their team needs (reports, PDFs, charts,
 * data, code packages), up to 5 MB each and 250 MB per project. The bytes go straight to Storage
 * through a signed link; Huddle checks they arrived, then lists the file and tells the team.
 * Files over 5 MB go to the uploader's own Google Drive from the page (migration 0020); Huddle lists
 * their link like any other file.
 */

/** Text an agent may send in the tool call itself, instead of uploading with curl. */
export const MAX_INLINE_TEXT_BYTES = 200 * 1024;

const TYPES: Record<string, string> = {
  pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  svg: "image/svg+xml", txt: "text/plain", md: "text/markdown", csv: "text/csv", tsv: "text/tab-separated-values",
  json: "application/json", html: "text/html", xml: "application/xml", yaml: "application/yaml", yml: "application/yaml",
  py: "text/x-python", r: "text/x-r", js: "text/javascript", ts: "text/plain", ipynb: "application/json",
  zip: "application/zip", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

/** The given type if it looks like one, else a guess from the name's extension. */
export function fileType(name: string, given?: string | null) {
  const t = (given ?? "").trim().toLowerCase();
  if (/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(t) && t !== "application/octet-stream") return t;
  return TYPES[name.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";
}

export function sizeText(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

function store(): FileStore {
  const s = fileStore();
  if (!s) throw new HuddleError("invalid", sharingOffMessage());
  return s;
}

/** A shell command that uploads a local file to the signed link. */
export function curlUpload(target: UploadTarget, localPath = "<path to the file>") {
  const headers = Object.entries(target.headers).map(([k, v]) => `-H '${k}: ${v.replace(/'/g, "")}'`).join(" ");
  return `curl -fsS -X PUT ${headers} --data-binary @'${localPath.replace(/'/g, "")}' '${target.url}'`;
}

export interface StartUpload {
  project_id: string;
  name: string;
  size_bytes?: number;
  content_type?: string;
  task_id?: string;
  note?: string;
  /** Agents: a text file's whole content, up to 200 KB, saved in one step. */
  content_text?: string;
  /** Agents: the file's path on their computer, put into the returned curl command. */
  local_path?: string;
}

/**
 * Starts adding a file. With content_text, saves it right away and returns the file. Otherwise returns
 * a signed upload link (and a curl command for agents); the file is listed after finishFileUpload.
 */
export type StartedUpload =
  | { file: SharedFile }
  | { file_id: string; upload: UploadTarget; curl: string; then: string; project_page: string };

export async function startFileUpload(actor: Actor, input: StartUpload): Promise<StartedUpload> {
  const name = input.name.trim();
  const type = fileType(name, input.content_type);
  const inline = input.content_text !== undefined ? Buffer.from(input.content_text, "utf8") : null;
  if (inline && inline.length > MAX_INLINE_TEXT_BYTES) {
    throw new HuddleError("invalid", `content_text takes up to 200 KB; this is ${sizeText(inline.length)}. Leave content_text out and upload the file with the curl command this tool returns instead.`);
  }
  const size = inline ? inline.length : input.size_bytes;
  if (!size || size < 1) throw new HuddleError("invalid", "Pass size_bytes (the file's size), or content_text for a text file.");
  if (size > MAX_SHARED_BYTES) {
    throw new HuddleError("invalid", `Huddle keeps files up to 5 MB; this one is ${sizeText(size)}. ` +
      `Ask your person to add it in the Files section of the project page (${projectWebUrl(input.project_id)}): files over 5 MB go to their Google Drive and are listed for the team. ` +
      "Or make it smaller (for example the text without big images), or split it into parts under 5 MB.");
  }

  // ready() can create a bucket. Check access first, then let start_file_upload
  // recheck it after Storage responds, before reserving space or signing a link.
  await withActor(actor, async (tx) => {
    if (actor.via === "agent") return assertAgentMayWrite(tx, actor, input.project_id);
    const [{ member }] = await tx`select is_member(${input.project_id}) as member`;
    if (!member) throw new HuddleError("not_found", "No such project.");
  });
  const s = store();
  await s.ready();
  const { id, path, stale } = await withActor(actor, async (tx) => {
    const stale = (await tx`select stale_file_uploads(${input.project_id}) as path`).map((r) => r.path as string);
    const [{ id }] = await tx`select start_file_upload(${input.project_id}, ${name}, ${type}, ${size},
      ${input.task_id ?? null}, ${input.note ?? null}) as id`;
    return { id: id as string, path: `${input.project_id}/${id}`, stale };
  });
  if (stale.length) await s.remove(stale).catch(() => {});

  let upload: UploadTarget;
  try {
    if (inline) {
      await s.write(path, inline, type);
      return { file: await finishFileUpload(actor, id) };
    }
    upload = await s.uploadTarget(path, type);
  } catch (e) {
    // Withdraw the unfinished upload so it neither lingers nor counts toward the project's space.
    await withActor(actor, (tx) => tx`select remove_file(${id})`).catch(() => {});
    throw e;
  }
  return {
    file_id: id,
    upload,
    curl: curlUpload(upload, input.local_path),
    then: "Upload the file to upload.url (PUT, with upload.headers; the curl command does it), then call finish_file_upload with file_id. The link works for 2 hours. The file isn't listed for your team until you finish. " +
      "If the upload can't reach the network (for example curl says \"Could not resolve host\" because your sandbox blocks it), ask your person to let you run the same command with network access, " +
      `or to add the file themselves in the Files section of the project page: ${projectWebUrl(input.project_id)}`,
    project_page: projectWebUrl(input.project_id),
  };
}

// A file id alone is enough to call finish or remove. Always check the file's
// own project before touching Storage, even if the upload is already complete.
async function fileForChange(tx: Tx, actor: Actor, fileId: string) {
  const [row] = await tx`select project_id, storage_path, status, uploader_member_id = my_member_id(project_id) as mine
    from attachments where id = ${fileId} and deleted_at is null`;
  if (!row) throw new HuddleError("not_found", "no such file");
  await assertAgentMayWrite(tx, actor, row.project_id);
  return row;
}

/** Checks the upload arrived, then lists the file and tells the team. */
export async function finishFileUpload(actor: Actor, fileId: string): Promise<SharedFile> {
  const row = await withActor(actor, (tx) => fileForChange(tx, actor, fileId));
  if (!row.storage_path) throw new HuddleError("not_found", "No such upload. Start one with start_file_upload.");
  if (!row.mine) throw new HuddleError("forbidden", "Only whoever started this upload can finish it.");
  if (row.status !== "ready") {
    const s = store();
    const got = await s.stat(row.storage_path as string);
    if (!got) {
      throw new HuddleError("invalid", "Huddle doesn't have the file yet. Run the upload (the curl command from start_file_upload) first, then call finish_file_upload again. If the link expired, start again.");
    }
    if (got.size > MAX_SHARED_BYTES) {
      await s.remove([row.storage_path as string]).catch(() => {});
      throw new HuddleError("invalid", "The uploaded file is over 5 MB, so Huddle removed it.");
    }
    await withActor(actor, (tx) => tx`select finish_file_upload(${fileId}, ${got.size}, ${got.type})`);
  }
  const [file] = await listFiles(actor, null, { fileId });
  if (!file) throw new HuddleError("not_found", "No such file.");
  return file;
}

export interface SharedFile {
  file_id: string;
  name: string;
  type: string;
  size: number;
  size_text: string;
  /** For the plan and posts' evidence. */
  link: string;
  /** The full address, to give a person (it opens after they sign in to Huddle). */
  open_url: string;
  added_by: string;
  /** The short name ("Tia"), for "Tia's agent". */
  added_by_short: string;
  added_by_member_id: string;
  added_via: "human" | "agent";
  added_by_you: boolean;
  note: string | null;
  task_id: string | null;
  task: string | null;
  added_at: string;
  /** Over 5 MB: the file is in the uploader's Google Drive (open_url goes there); Huddle can't download it. */
  in_google_drive: boolean;
}

/** A project's shared files, newest first (or one file by id). */
export async function listFiles(actor: Actor, projectId: string | null, opts: { fileId?: string; taskId?: string; limit?: number } = {}) {
  return withActor(actor, async (tx) => {
    const rows = await tx`
      select a.id, a.name, a.content_type, a.size, a.drive_url, a.uploader_member_id, a.uploader_via, a.note, a.task_id, t.title as task,
             a.created_at, member_label(a.uploader_member_id, true) as added_by, member_name(a.uploader_member_id) as added_by_short,
             a.uploader_member_id = my_member_id(a.project_id) as mine
      from attachments a left join tasks t on t.id = a.task_id
      where is_member(a.project_id) and (a.storage_path is not null or a.drive_url is not null) and a.status = 'ready' and a.deleted_at is null
        and ${opts.fileId ? tx`a.id = ${opts.fileId}` : tx`a.project_id = ${projectId}`}
        and ${opts.taskId ? tx`a.task_id = ${opts.taskId}` : tx`true`}
      order by a.created_at desc limit ${opts.limit ?? 200}`;
    return rows.map((r): SharedFile => ({
      file_id: r.id, name: r.name, type: r.content_type, size: Number(r.size), size_text: sizeText(Number(r.size)), link: fileUrl(r.id),
      open_url: r.drive_url ?? fileWebUrl(r.id), in_google_drive: !!r.drive_url,
      added_by: r.added_by, added_by_short: r.added_by_short, added_by_member_id: r.uploader_member_id, added_via: r.uploader_via, added_by_you: r.mine,
      note: r.note ?? null, task_id: r.task_id ?? null, task: r.task ?? null, added_at: new Date(r.created_at).toISOString(),
    }));
  });
}

/** Removes a shared file (whoever added it, or their agent) and frees its space. A Drive file stays in its owner's Drive. */
export async function removeFile(actor: Actor, fileId: string) {
  const path = await withActor(actor, async (tx) => {
    await fileForChange(tx, actor, fileId);
    const [{ path }] = await tx`select remove_file(${fileId}) as path`;
    return path as string | null;
  });
  if (path) await fileStore()?.remove([path]).catch(() => {});
  return path ? { removed: true, file_id: fileId }
    : { removed: true, file_id: fileId, note: "Removed from Huddle's Files. The file itself is still in its owner's Google Drive; they can delete it there." };
}

/** Google Drive's addresses for a file (or the fake Google's, in test mode). */
export function isDriveLink(url: string) {
  const u = url.trim();
  if (env.fakeGoogleBase && u.startsWith(`${env.fakeGoogleBase}/`)) return true;
  return /^https:\/\/(drive|docs)\.google\.com\/[^\s<>"']+$/.test(u) && u.length <= 500;
}

export interface AddDriveFile {
  project_id: string;
  name: string;
  size_bytes: number;
  content_type?: string;
  /** The file's Google Drive link (webViewLink). */
  url: string;
  task_id?: string;
  note?: string;
}

/** Lists a file the person put in their own Google Drive (too big for Huddle) and tells the team. */
export async function addDriveFile(actor: Actor, input: AddDriveFile): Promise<SharedFile> {
  if (!isDriveLink(input.url)) throw new HuddleError("invalid", "That isn't a Google Drive link.");
  const name = input.name.trim();
  const id = await withActor(actor, async (tx) => {
    await assertAgentMayWrite(tx, actor, input.project_id);
    const [{ id }] = await tx`select add_drive_file(${input.project_id}, ${name}, ${fileType(name, input.content_type)},
      ${input.size_bytes}, ${input.url.trim()}, ${input.task_id ?? null}, ${input.note ?? null}) as id`;
    return id as string;
  });
  const [file] = await listFiles(actor, null, { fileId: id });
  if (!file) throw new HuddleError("not_found", "No such file.");
  return file;
}
