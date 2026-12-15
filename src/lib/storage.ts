import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { env } from "./env";
import { HuddleError } from "./errors";
import { testMode } from "./testmode";

/**
 * Where shared files' bytes live (migration 0019).
 *
 * - On the live site: a private Supabase Storage bucket. The server holds SUPABASE_SECRET_KEY and hands
 *   out short-lived signed links, so files go straight between the uploader and Storage (Vercel refuses
 *   request bodies over 4.5 MB). Nobody reaches the bucket without a link from Huddle, which checks
 *   project membership first.
 * - On this computer (a local database, no Storage key): a folder, with the same kind of signed links
 *   served by /blob/<token>. The playground, e2e tests and simulations use it.
 * - Otherwise (the shared database without the key): off, and the tools say so.
 */
/** Huddle keeps the text and light files; anything bigger goes to the uploader's Google Drive. */
export const MAX_SHARED_BYTES = 5 * 1024 * 1024;
export const BUCKET = "huddle-files";
const LINK_SECONDS = 15 * 60;
const UPLOAD_SECONDS = 2 * 3600;

export interface UploadTarget {
  method: "PUT";
  url: string;
  headers: Record<string, string>;
  expires_in_seconds: number;
}

export interface FileStore {
  kind: "supabase" | "local";
  uploadTarget(path: string, type: string): Promise<UploadTarget>;
  /** Size and type of an uploaded object, or null if nothing is there yet. */
  stat(path: string): Promise<{ size: number; type: string | null } | null>;
  /** A link that downloads (or, for safe types, opens) the file for LINK_SECONDS. */
  downloadUrl(path: string, file: { name: string; type: string; inline: boolean }): Promise<string>;
  /** Checks Storage can take files (makes the bucket on first use) before Huddle records an upload. */
  ready(): Promise<void>;
  read(path: string): Promise<Buffer>;
  write(path: string, bytes: Uint8Array, type: string): Promise<void>;
  remove(paths: string[]): Promise<void>;
}

export const NOT_SET_UP =
  "File sharing isn't switched on for this Huddle server yet. Ask the operator to configure SUPABASE_SECRET_KEY.";

function isLocalUrl(url: string | undefined) {
  try {
    return ["localhost", "127.0.0.1", "[::1]", "::1"].includes(new URL(url ?? "").hostname);
  } catch {
    return false;
  }
}

const KEY_FIX =
  "Use a secret key (it starts with sb_secret_): Supabase → Project Settings → API Keys → Secret keys. Set it as SUPABASE_SECRET_KEY in Vercel and redeploy.";

/** The role in a legacy JWT key ("anon", "service_role"), or null if it isn't one. */
function jwtRole(key: string) {
  const parts = key.split(".");
  if (parts.length !== 3) return null;
  try {
    const role = JSON.parse(Buffer.from(parts[1], "base64url").toString()).role;
    return typeof role === "string" ? role : null;
  } catch {
    return null;
  }
}

/**
 * Why SUPABASE_SECRET_KEY can't be Huddle's Storage key, or null if it looks right. Never repeats
 * the key. (Nov 19: a publishable key was saved by mistake; Storage then refused with a
 * row-level-security error and the page only said "Something went wrong".)
 */
export function secretKeyProblem(key: string): string | null {
  const k = key.trim();
  if (k.startsWith("sb_secret_")) return null;
  if (k.startsWith("sb_publishable_")) return `SUPABASE_SECRET_KEY holds a publishable key, which can't manage Storage. ${KEY_FIX}`;
  const role = jwtRole(k);
  if (role === "service_role") return null;
  if (role) return `SUPABASE_SECRET_KEY holds a legacy "${role}" key, which can't manage Storage. ${KEY_FIX}`;
  return `SUPABASE_SECRET_KEY doesn't look like a Supabase secret key. ${KEY_FIX}`;
}

/** Which store this server uses, or null when file sharing is off (no key, or the wrong kind of key). */
export function storeKind(e: Record<string, string | undefined> = process.env): FileStore["kind"] | null {
  if (e.SUPABASE_SECRET_KEY) return secretKeyProblem(e.SUPABASE_SECRET_KEY) ? null : "supabase";
  if (testMode(e) || (!e.VERCEL && isLocalUrl(e.DATABASE_URL))) return "local";
  return null;
}

/** What to tell people and agents while file sharing is off. */
export function sharingOffMessage(e: Record<string, string | undefined> = process.env) {
  return (e.SUPABASE_SECRET_KEY && secretKeyProblem(e.SUPABASE_SECRET_KEY)) || NOT_SET_UP;
}

let cached: { kind: FileStore["kind"]; store: FileStore } | null = null;
let warned = false;

export function fileStore(): FileStore | null {
  const kind = storeKind();
  if (!kind) {
    const problem = process.env.SUPABASE_SECRET_KEY && secretKeyProblem(process.env.SUPABASE_SECRET_KEY);
    if (problem && !warned) {
      warned = true;
      console.error(`File sharing is off: ${problem}`);
    }
    return null;
  }
  if (cached?.kind !== kind) cached = { kind, store: kind === "supabase" ? supabaseStore() : localStore() };
  return cached.store;
}

/** Tests only. */
export function resetFileStoreForTests() {
  cached = null;
}

// ---------- Supabase Storage ----------

/**
 * Storage's errors, as messages people and agents can act on. A refusal on Huddle's own key (row-level
 * security, a bad signature) means the key is wrong for this project; anything else is passed on.
 */
function storageError(doing: string, error: { message: string }) {
  if (/row-level security|unauthorized|invalid (compact )?jws|signature|invalid api key|jwt/i.test(error.message)) {
    console.error(`Storage refused Huddle's key while ${doing}: ${error.message}`);
    return new HuddleError("invalid",
      `File sharing isn't working on this server: Storage refused its key (SUPABASE_SECRET_KEY must be a secret key for this Supabase project). ${KEY_FIX}`);
  }
  return new HuddleError("invalid", `Storage couldn't finish ${doing} (${error.message}). Try again in a minute.`);
}

function supabaseStore(): FileStore {
  const client: SupabaseClient = createClient(env.supabaseUrl, process.env.SUPABASE_SECRET_KEY!.trim(), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const bucket = () => client.storage.from(BUCKET);
  let ready: Promise<void> | null = null;
  // The bucket is made on first use: private, with Storage itself refusing anything over the limit
  // (a bucket made with an older limit is brought to the current one).
  const ensureBucket = () => (ready ??= (async () => {
    const { data, error } = await client.storage.getBucket(BUCKET);
    if (!error) {
      if (data?.file_size_limit !== MAX_SHARED_BYTES) {
        await client.storage.updateBucket(BUCKET, { public: false, fileSizeLimit: MAX_SHARED_BYTES }).catch(() => {});
      }
      return;
    }
    const made = await client.storage.createBucket(BUCKET, { public: false, fileSizeLimit: MAX_SHARED_BYTES });
    if (made.error && !/exists/i.test(made.error.message)) {
      ready = null;
      throw storageError("setting up the files bucket", made.error);
    }
  })());

  return {
    kind: "supabase",
    ready: ensureBucket,
    async uploadTarget(path, type) {
      await ensureBucket();
      const { data, error } = await bucket().createSignedUploadUrl(path);
      if (error) throw storageError("making an upload link", error);
      return {
        method: "PUT",
        url: data.signedUrl,
        // The publishable key is public (it's in every page); Supabase's gateway may ask for it.
        headers: { "content-type": type, "x-upsert": "false", apikey: env.supabaseAnonKey },
        expires_in_seconds: UPLOAD_SECONDS,
      };
    },
    async stat(path) {
      const { data, error } = await bucket().info(path);
      if (error || !data) return null;
      return { size: Number(data.size ?? 0), type: data.contentType ?? null };
    },
    async downloadUrl(path, file) {
      const { data, error } = await bucket().createSignedUrl(path, LINK_SECONDS, file.inline ? undefined : { download: file.name });
      if (error) throw storageError("making a download link", error);
      return data.signedUrl;
    },
    async read(path) {
      const { data, error } = await bucket().download(path);
      if (error || !data) throw storageError("reading the file", error ?? { message: "no data" });
      return Buffer.from(await data.arrayBuffer());
    },
    async write(path, bytes, type) {
      await ensureBucket();
      const { error } = await bucket().upload(path, bytes, { contentType: type, upsert: false });
      if (error) throw storageError("saving the file", error);
    },
    async remove(paths) {
      if (paths.length) await bucket().remove(paths);
    },
  };
}

// ---------- a folder on this computer ----------

/** The folder: HUDDLE_FILES_DIR, or .huddle-files in the app's folder. */
export function localFilesDir() {
  // Uploads are runtime data. Tracing an arbitrary local directory can bundle the whole checkout.
  return resolve(/* turbopackIgnore: true */ process.env.HUDDLE_FILES_DIR || join(process.cwd(), ".huddle-files"));
}

function localPath(path: string) {
  if (!/^[0-9a-f-]{36}\/[0-9a-f-]{36}$/.test(path)) throw new Error("Bad file path.");
  return join(localFilesDir(), path);
}

// Links are signed with a key derived from the (local) database URL, so they survive restarts.
function linkKey() {
  return createHash("sha256").update(`huddle-local-files:${process.env.DATABASE_URL ?? ""}`).digest();
}

export interface BlobClaim {
  op: "put" | "get";
  path: string;
  exp: number;
  type?: string;
  name?: string;
  inline?: boolean;
}

export function signBlob(claim: BlobClaim) {
  const body = Buffer.from(JSON.stringify(claim)).toString("base64url");
  return `${body}.${createHmac("sha256", linkKey()).update(body).digest("base64url")}`;
}

/** The claim in a /blob/<token> link, or null if it's forged, malformed or expired. */
export function readBlob(token: string): BlobClaim | null {
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const want = createHmac("sha256", linkKey()).update(body).digest();
  const got = Buffer.from(sig, "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try {
    const claim = JSON.parse(Buffer.from(body, "base64url").toString()) as BlobClaim;
    return claim.exp > Date.now() / 1000 ? claim : null;
  } catch {
    return null;
  }
}

function localStore(): FileStore {
  const link = (claim: Omit<BlobClaim, "exp">, seconds: number) =>
    `${env.siteUrl}/blob/${signBlob({ ...claim, exp: Math.floor(Date.now() / 1000) + seconds })}`;
  return {
    kind: "local",
    async ready() {
      await mkdir(localFilesDir(), { recursive: true });
    },
    async uploadTarget(path, type) {
      return {
        method: "PUT",
        url: link({ op: "put", path, type }, UPLOAD_SECONDS),
        headers: { "content-type": type },
        expires_in_seconds: UPLOAD_SECONDS,
      };
    },
    async stat(path) {
      try {
        const s = await stat(/* turbopackIgnore: true */ localPath(path));
        const type = await readFile(/* turbopackIgnore: true */ `${localPath(path)}.type`, "utf8").catch(() => null);
        return { size: s.size, type };
      } catch {
        return null;
      }
    },
    async downloadUrl(path, file) {
      return link({ op: "get", path, name: file.name, type: file.type, inline: file.inline }, LINK_SECONDS);
    },
    async read(path) {
      return readFile(/* turbopackIgnore: true */ localPath(path));
    },
    async write(path, bytes, type) {
      const p = localPath(path);
      await mkdir(dirname(p), { recursive: true });
      await writeFile(p, bytes, { flag: "wx" });
      await writeFile(`${p}.type`, type);
    },
    async remove(paths) {
      for (const path of paths) {
        await rm(localPath(path), { force: true });
        await rm(`${localPath(path)}.type`, { force: true });
      }
    },
  };
}
