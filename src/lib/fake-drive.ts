import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The fake Google Drive behind /fake-google (test mode only). It answers the
 * few calls lib/drive.ts makes, and keeps what it was given as JSON files, so
 * a test can check what would have reached Google: names, converted types,
 * folders and who each file was shared with. File contents are counted, not kept.
 */
export interface FakeItem {
  id: string;
  name: string;
  mimeType: string;
  owner: string;
  parents: string[];
  appProperties: Record<string, string>;
  size: number;
  uploadType?: string;
  sharedWith: { email: string; role: string }[];
  createdAt: string;
}

export function fakeDriveDir() {
  const db = (() => { try { return new URL(process.env.DATABASE_URL ?? "").pathname.slice(1) || "default"; } catch { return "default"; } })();
  const dir = process.env.HUDDLE_FAKE_GOOGLE_DIR ?? join(tmpdir(), "huddle-fake-google", db);
  mkdirSync(/*turbopackIgnore: true*/ dir, { recursive: true });
  return dir;
}

const safeId = (id: string) => /^[\w-]{10,64}$/.test(id);
export const newId = () => randomBytes(21).toString("base64url");

export function saveItem(item: FakeItem) {
  writeFileSync(/*turbopackIgnore: true*/ join(fakeDriveDir(), `${item.id}.json`), JSON.stringify(item, null, 2));
}

export function getItem(id: string): FakeItem | null {
  if (!safeId(id)) return null;
  try {
    return JSON.parse(readFileSync(/*turbopackIgnore: true*/ join(fakeDriveDir(), `${id}.json`), "utf8"));
  } catch {
    return null;
  }
}

export function allItems(): FakeItem[] {
  const dir = fakeDriveDir();
  return readdirSync(/*turbopackIgnore: true*/ dir).filter((f) => f.endsWith(".json") && !f.endsWith(".session.json"))
    .map((f) => JSON.parse(readFileSync(/*turbopackIgnore: true*/ join(dir, f), "utf8")) as FakeItem)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export function saveSession(id: string, data: Omit<FakeItem, "id" | "size" | "sharedWith" | "createdAt">) {
  writeFileSync(/*turbopackIgnore: true*/ join(fakeDriveDir(), `${id}.session.json`), JSON.stringify(data));
}

export function takeSession(id: string): Omit<FakeItem, "id" | "size" | "sharedWith" | "createdAt"> | null {
  if (!safeId(id)) return null;
  try {
    return JSON.parse(readFileSync(/*turbopackIgnore: true*/ join(fakeDriveDir(), `${id}.session.json`), "utf8"));
  } catch {
    return null;
  }
}

/** The person a fake access token belongs to ("fake.<email>"), or null. */
export function ownerOf(authorization: string | null): string | null {
  const m = authorization?.match(/^Bearer fake\.(.+)$/);
  if (!m) return null;
  const email = decodeURIComponent(m[1]);
  return /^[^@\s]+@[^@\s]+$/.test(email) ? email : null;
}

/** The folder search lib/drive.ts makes: `appProperties has { key='huddleProject' and value='…' }`. */
export function findFolders(owner: string, q: string): FakeItem[] {
  const value = q.match(/key='huddleProject' and value='([^']+)'/)?.[1];
  return allItems().filter((i) => i.owner === owner && i.mimeType === "application/vnd.google-apps.folder"
    && (!value || i.appProperties.huddleProject === value));
}
