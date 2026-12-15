import { withActor, type Actor } from "@/lib/db";
import { env } from "@/lib/env";
import { HuddleError } from "@/lib/errors";
import { MAX_CONTEXT_CHARS, pdfText, tidyText } from "@/lib/extract";
import { fileStore, sharingOffMessage } from "@/lib/storage";
import { myMemberId } from "./projects";

// Kept small so the database stays small: the editor shrinks images before
// upload, and big files belong in Google Drive (the plan previews Drive links).
export const MAX_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_PROJECT_BYTES = 10 * 1024 * 1024;
const PUT_IN_DRIVE = "Put it in Google Drive and paste the link into the plan; Huddle shows a preview.";

/** Types a browser may show inline. Anything else (HTML and SVG included) is served as a download. */
const INLINE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf", "text/plain"];
export const IMAGE_TYPES = INLINE_TYPES.filter((t) => t.startsWith("image/"));

export function isInlineType(type: string) {
  return INLINE_TYPES.includes(type);
}

/** Response headers for serving a file: safe types open in the browser, the rest download, and nothing runs scripts. */
export function fileHeaders(file: { name: string; type: string; size: number; inline?: boolean }) {
  const inline = file.inline ?? isInlineType(file.type);
  const headers: Record<string, string> = {
    "content-type": inline ? (file.type === "text/plain" ? "text/plain; charset=utf-8" : file.type) : "application/octet-stream",
    "content-length": String(file.size),
    "content-disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
    "x-content-type-options": "nosniff",
    // Files never change; members' browsers may keep them, shared caches may not.
    "cache-control": "private, max-age=31536000, immutable",
  };
  // Chrome's PDF viewer doesn't open under a sandbox policy; PDFs get the browser's own viewer.
  if (file.type !== "application/pdf") headers["content-security-policy"] = "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'";
  return headers;
}

/** Where a file is served, and what the plan's Markdown links to. */
export function fileUrl(id: string) {
  return `/files/${id}`;
}

/**
 * The file's full address, for agents to give their person (it opens after signing in). A bare
 * /files/<id> sent Codex hunting for the site's address: it drove the person's Chrome and searched
 * their files (live check, Nov 19).
 */
export function fileWebUrl(id: string) {
  return `${env.siteUrl}${fileUrl(id)}`;
}

/** A project page's full address. */
export function projectWebUrl(id: string) {
  return `${env.siteUrl}/p/${id}`;
}

/** A person adds a file to a project. Returns what the editor needs to link to it. */
export async function addAttachment(actor: Actor, projectId: string, file: { name: string; type: string; bytes: Uint8Array }) {
  if (actor.via !== "human") throw new HuddleError("forbidden", "Only people add files, on the project page.");
  const name = file.name.replace(/[\\/\u0000-\u001f]/g, " ").trim().slice(0, 200) || "file";
  const type = /^[\w.+-]+\/[\w.+-]+$/.test(file.type) ? file.type.toLowerCase().slice(0, 100) : "application/octet-stream";
  if (file.bytes.length === 0) throw new HuddleError("invalid", "That file is empty.");
  if (file.bytes.length > MAX_FILE_BYTES) throw new HuddleError("invalid", `Huddle keeps files up to 2 MB. ${PUT_IN_DRIVE}`);
  return withActor(actor, async (tx) => {
    const me = await myMemberId(tx, projectId);
    const [{ used }] = await tx`select coalesce(sum(size), 0)::bigint as used from attachments
      where project_id = ${projectId} and data is not null`;
    if (Number(used) + file.bytes.length > MAX_PROJECT_BYTES) {
      throw new HuddleError("invalid", `This project has used its 10 MB for files. ${PUT_IN_DRIVE}`);
    }
    const [row] = await tx`
      insert into attachments (project_id, uploader_member_id, name, content_type, size, data)
      values (${projectId}, ${me}, ${name}, ${type}, ${file.bytes.length}, ${Buffer.from(file.bytes)})
      returning id`;
    return { id: row.id as string, url: fileUrl(row.id as string), name, type, is_image: IMAGE_TYPES.includes(type) };
  });
}

export interface StoredFile {
  id: string;
  name: string;
  type: string;
  size: number;
  /** Plan files: the bytes. Shared files keep theirs in Storage (storagePath) or in someone's Google Drive (driveUrl). */
  data: Buffer | null;
  storagePath: string | null;
  driveUrl: string | null;
  /** Who added it, for "it's in Tia's Google Drive". */
  addedBy: string;
}

/** A file, for a member of its project (person or agent). Removed files and unfinished uploads aren't found. */
export async function getAttachment(actor: Actor, id: string): Promise<StoredFile> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new HuddleError("not_found", "No such file.");
  return withActor(actor, async (tx) => {
    const [row] = await tx`select id, name, content_type, size, data, storage_path, drive_url,
             member_label(uploader_member_id, true) as added_by from attachments
      where id = ${id} and is_member(project_id) and status = 'ready' and deleted_at is null`;
    if (!row) throw new HuddleError("not_found", "No such file, or it isn't in any of your projects (or it was removed).");
    return {
      id: row.id as string, name: row.name as string, type: row.content_type as string, size: Number(row.size),
      data: (row.data as Buffer | null) ?? null, storagePath: (row.storage_path as string | null) ?? null,
      driveUrl: (row.drive_url as string | null) ?? null, addedBy: row.added_by as string,
    };
  });
}

/** A short-lived link to a shared file in Storage. */
export async function sharedFileLink(file: StoredFile) {
  const store = fileStore();
  if (!store || !file.storagePath) throw new HuddleError("invalid", sharingOffMessage());
  return store.downloadUrl(file.storagePath, { name: file.name, type: file.type, inline: isInlineType(file.type) });
}

// What get_file reads into the reply; bigger files come as a download link only.
const READ_LIMITS = { image: 4 * 1024 * 1024, text: 10 * 1024 * 1024 };

/** The file id in a plan link: a bare id, `/files/<id>`, or the full URL. */
export function fileIdFrom(ref: string) {
  const m = ref.trim().match(/(?:^|\/files\/)([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[/?#]|$)/i);
  if (!m) throw new HuddleError("invalid", "Pass a file link from the plan (/files/<id>) or its id.");
  return m[1].toLowerCase();
}

interface FileMeta {
  name: string;
  type: string;
  size: number;
  /** Shared files: a link the agent can download with curl, for 15 minutes. */
  download?: { url: string; curl: string };
  /** Files over 5 MB live in the uploader's Google Drive; Huddle keeps only this link. */
  google_drive_url?: string;
}

export type FileForAgent =
  | (FileMeta & { kind: "image"; base64: string })
  | (FileMeta & { kind: "text"; text: string; truncated: boolean })
  | (FileMeta & { kind: "none"; note: string });

/** A shell-safe curl command that saves the file under its own name. */
export function curlDownload(url: string, name: string) {
  const safe = name.replace(/[^\p{L}\p{N} ._()-]/gu, "_").replace(/^[.-]+/, "") || "file";
  return `curl -fsSL -o '${safe.replace(/'/g, "")}' '${url.replace(/'/g, "%27")}'`;
}

/**
 * A plan file as an agent can read it: images as images, PDFs and plain text
 * as text. Other types (and scanned PDFs) come back with a note instead.
 */
export async function readFileForAgent(actor: Actor, ref: string): Promise<FileForAgent> {
  const file = await getAttachment(actor, fileIdFrom(ref));
  const meta: FileMeta = { name: file.name, type: file.type, size: file.size };
  let data = file.data;
  if (file.driveUrl) {
    return { ...meta, kind: "none", google_drive_url: file.driveUrl, note: driveNote(file.addedBy, file.driveUrl) };
  }
  if (file.storagePath) {
    const url = await sharedFileLink(file);
    meta.download = { url, curl: curlDownload(url, file.name) };
    const readable = IMAGE_TYPES.includes(file.type) ? file.size <= READ_LIMITS.image
      : isReadableText(file.type) && file.size <= READ_LIMITS.text;
    if (!readable) {
      return { ...meta, kind: "none", note: "Download it with the command in download.curl (the link works for 15 minutes; call get_file again for a new one)." };
    }
    data = await fileStore()!.read(file.storagePath);
  }
  if (!data) throw new HuddleError("not_found", "No such file.");
  if (IMAGE_TYPES.includes(file.type)) return { ...meta, kind: "image", base64: data.toString("base64") };

  let text = "";
  if (file.type !== "application/pdf" && isReadableText(file.type)) text = data.toString("utf8");
  else if (file.type === "application/pdf") {
    try {
      text = await pdfText(new Uint8Array(data));
    } catch {
      return { ...meta, kind: "none", note: "Huddle couldn't read this PDF. Ask the teammate who added it what it says." };
    }
  } else {
    return { ...meta, kind: "none", note: meta.download
      ? "Huddle reads images, PDFs and text files into the reply; download this one with download.curl."
      : "Huddle can show agents images, PDFs and plain text; this file is another type. Ask the teammate who added it what it says." };
  }
  text = tidyText(text);
  if (!text) return { ...meta, kind: "none", note: "This file has no readable text (it may be a scanned image). Ask the teammate who added it what it says." };
  return { ...meta, kind: "text", text: text.slice(0, MAX_CONTEXT_CHARS), truncated: text.length > MAX_CONTEXT_CHARS };
}

/** What an agent is told about a file kept in someone's Google Drive. */
export function driveNote(addedBy: string, url: string) {
  return `This file is in ${addedBy}'s Google Drive (${url}), shared with the project's members; Huddle keeps only the link, so it can't read or download it for you. ` +
    "Open it with your own Google Drive tools if you have them, or ask your person to open it.";
}

/** Types get_file reads as text: plain text, Markdown, CSV, JSON, code, and PDFs (through pdfText). */
export function isReadableText(type: string) {
  return type === "application/pdf" || type.startsWith("text/") || ["application/json", "application/xml",
    "application/x-yaml", "application/yaml", "application/javascript", "application/x-python"].includes(type);
}
