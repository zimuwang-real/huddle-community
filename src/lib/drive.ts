/**
 * Puts a file in the person's own Google Drive, straight from the browser, so
 * big files never reach Huddle's server or database. The plan keeps only the
 * link, which shows as a preview (lib/embeds.ts).
 *
 * Uses Google's `drive.file` permission: Huddle can only see the files it
 * creates. The permission is asked for in a popup on the person's click and
 * kept in memory for about an hour. Files go in a "Huddle – <project>" folder,
 * are shared with the project's other members as editors (decision F9), and
 * Word, PowerPoint and Excel files become Google Docs, Slides and Sheets.
 *
 */

export interface DriveTarget {
  clientId: string;
  projectId: string;
  projectTitle: string;
  /** The person's own email, to pick their Google account in the popup. */
  me: string;
  /** The other members' emails; each gets edit access. */
  teammates: string[];
  /** Test mode only: a fake Google on the local server (app/fake-google) instead of Google's addresses. */
  googleBase?: string;
}

export interface DriveFile { url: string; name: string; notShared: string[] }

const SCOPE = "https://www.googleapis.com/auth/drive.file";
/** Google's addresses, or the fake Google's in test mode. */
function urls(base?: string) {
  return base
    ? { script: `${base}/gsi/client`, api: `${base}/drive/v3`, upload: `${base}/upload/drive/v3/files?uploadType=resumable&fields=id,name,webViewLink` }
    : {
      script: "https://accounts.google.com/gsi/client",
      api: "https://www.googleapis.com/drive/v3",
      upload: "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,webViewLink",
    };
}
const FOLDER = "application/vnd.google-apps.folder";
const MB = 1024 * 1024;

/** Office files and what Google turns them into; Google converts Docs up to 50 MB, Slides and Sheets up to 100 MB. */
const CONVERT: [RegExp, RegExp, string, number][] = [
  [/wordprocessingml|^application\/msword$|opendocument\.text/, /\.(docx?|odt)$/i, "application/vnd.google-apps.document", 50 * MB],
  [/presentationml|ms-powerpoint|opendocument\.presentation/, /\.(pptx?|odp)$/i, "application/vnd.google-apps.presentation", 100 * MB],
  [/spreadsheetml|ms-excel|opendocument\.spreadsheet/, /\.(xlsx?|ods)$/i, "application/vnd.google-apps.spreadsheet", 100 * MB],
];

/** For browsers that don't say what an Office file is; Google needs the type to convert it. */
const OFFICE_TYPES: Record<string, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  doc: "application/msword", ppt: "application/vnd.ms-powerpoint", xls: "application/vnd.ms-excel",
};

/** The Google type an Office file becomes, or null for files kept as they are. */
export function googleTypeFor(file: { name: string; type: string; size: number }): string | null {
  const hit = CONVERT.find(([type, ext]) => type.test(file.type) || ext.test(file.name));
  return hit && file.size <= hit[3] ? hit[2] : null;
}

/** Office files go to Drive even when small: Huddle can't preview them and Google can. */
export function isOfficeFile(file: { name: string; type: string }) {
  return CONVERT.some(([type, ext]) => type.test(file.type) || ext.test(file.name));
}

export class DriveError extends Error {}

// ---------- the permission ----------

interface TokenResponse { access_token?: string; expires_in?: number; scope?: string; error?: string }
interface GoogleOAuth {
  initTokenClient(config: {
    client_id: string; scope: string; login_hint?: string;
    callback: (r: TokenResponse) => void;
    error_callback?: (e: { type: string }) => void;
  }): { requestAccessToken(): void };
}
declare global {
  interface Window { google?: { accounts?: { oauth2?: GoogleOAuth } } }
}

let script: Promise<void> | null = null;
let token: { value: string; expires: number } | null = null;

/**
 * Loads Google's sign-in script ahead of the click, so the popup opens while
 * the click still counts (browsers block popups a few seconds later).
 */
export function prepareDrive(googleBase?: string): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  script ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = urls(googleBase).script;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      script = null;
      reject(new DriveError("Google's sign-in script didn't load. Check your connection and try again."));
    };
    document.head.appendChild(s);
  });
  return script;
}

/** Asks Google for the Drive permission (a popup the first time), or reuses one that's still fresh. */
async function getToken(target: DriveTarget): Promise<string> {
  if (token && token.expires > Date.now() + 60_000) return token.value;
  await prepareDrive(target.googleBase);
  const oauth = window.google?.accounts?.oauth2;
  if (!oauth) throw new DriveError("Google's sign-in script didn't load. Try again.");
  return new Promise((resolve, reject) => {
    oauth.initTokenClient({
      client_id: target.clientId,
      scope: SCOPE,
      login_hint: target.me || undefined,
      callback: (r) => {
        if (!r.access_token || r.error) return reject(new DriveError("Google didn't give Huddle permission, so nothing was uploaded."));
        if (!r.scope?.split(" ").includes(SCOPE)) {
          return reject(new DriveError("Huddle needs the Google Drive box ticked in Google's window to add files. Nothing was uploaded."));
        }
        token = { value: r.access_token, expires: Date.now() + (r.expires_in ?? 3600) * 1000 };
        resolve(r.access_token);
      },
      error_callback: (e) => reject(new DriveError(e.type === "popup_failed_to_open"
        ? "Your browser blocked Google's window. Allow popups for Huddle and try again."
        : "Google's window was closed, so nothing was uploaded.")),
    }).requestAccessToken();
  });
}

// ---------- Drive calls ----------

/** Turns a Drive error into something a person can act on. */
async function failure(res: Response): Promise<DriveError> {
  const body = await res.json().catch(() => null);
  const reason: string = body?.error?.errors?.[0]?.reason ?? body?.error?.status ?? "";
  const message: string = body?.error?.message ?? "";
  if (res.status === 401) {
    token = null;
    return new DriveError("Google's permission ran out. Try again.");
  }
  if (reason === "storageQuotaExceeded") return new DriveError("Your Google Drive is full, so the file couldn't be added.");
  if (reason === "accessNotConfigured" || reason === "SERVICE_DISABLED" || /has not been used|is disabled/.test(message)) {
    return new DriveError("Google Drive isn't turned on for Huddle yet (a one-time Google Cloud setup). Put the file in Drive yourself and paste the link for now.");
  }
  return new DriveError(`Google Drive refused the file${message ? `: ${message}` : "."}`);
}

async function call<T>(auth: string, url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { authorization: `Bearer ${auth}`, ...(init.body ? { "content-type": "application/json" } : {}), ...init.headers },
  });
  if (!res.ok) throw await failure(res);
  return res.json() as Promise<T>;
}

/** The project's folder in the person's Drive, found by a hidden tag so renaming it doesn't matter. */
async function projectFolder(auth: string, target: DriveTarget): Promise<string> {
  const API = urls(target.googleBase).api;
  const q = `mimeType='${FOLDER}' and trashed=false and appProperties has { key='huddleProject' and value='${target.projectId}' }`;
  const found = await call<{ files: { id: string }[] }>(auth, `${API}/files?fields=files(id)&pageSize=1&q=${encodeURIComponent(q)}`);
  if (found.files[0]) return found.files[0].id;
  const made = await call<{ id: string }>(auth, `${API}/files?fields=id`, {
    method: "POST",
    body: JSON.stringify({ name: `Huddle – ${target.projectTitle}`.slice(0, 200), mimeType: FOLDER, appProperties: { huddleProject: target.projectId } }),
  });
  return made.id;
}

/** Sends the bytes to Google's upload address, reporting progress (0–1). */
function send(session: string, file: File, onProgress: (share: number) => void): Promise<Response> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", session);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => resolve(new Response(xhr.responseText || null, { status: xhr.status }));
    xhr.onerror = () => reject(new DriveError("The upload to Google Drive was interrupted. Try again."));
    xhr.send(file);
  });
}

/**
 * Puts one file in the person's Drive and shares it with their teammates.
 * Must be called from the person's click (the first time opens Google's popup).
 */
export async function putInDrive(target: DriveTarget, file: File, onProgress: (share: number) => void = () => {}): Promise<DriveFile> {
  const auth = await getToken(target);
  const folder = await projectFolder(auth, target);
  const googleType = googleTypeFor(file);
  const name = googleType ? file.name.replace(/\.[^.]+$/, "") : file.name;

  const { api: API, upload: UPLOAD } = urls(target.googleBase);
  const start = await fetch(UPLOAD, {
    method: "POST",
    headers: {
      authorization: `Bearer ${auth}`,
      "content-type": "application/json; charset=UTF-8",
      "x-upload-content-type": file.type || OFFICE_TYPES[file.name.split(".").pop()?.toLowerCase() ?? ""] || "application/octet-stream",
      "x-upload-content-length": String(file.size),
    },
    body: JSON.stringify({ name, parents: [folder], ...(googleType ? { mimeType: googleType } : {}) }),
  });
  const session = start.ok ? start.headers.get("location") : null;
  if (!start.ok) throw await failure(start);
  if (!session) throw new DriveError("Google Drive didn't accept the upload. Try again.");

  const done = await send(session, file, onProgress);
  if (!done.ok) throw await failure(done);
  const made = (await done.json()) as { id: string; name: string; webViewLink?: string };

  const notShared: string[] = [];
  for (const email of new Set(target.teammates.filter((e) => e && e !== target.me))) {
    try {
      await call(auth, `${API}/files/${made.id}/permissions?sendNotificationEmail=false&fields=id`, {
        method: "POST",
        body: JSON.stringify({ type: "user", role: "writer", emailAddress: email }),
      });
    } catch {
      notShared.push(email);
    }
  }
  return { url: made.webViewLink ?? `https://drive.google.com/file/d/${made.id}/view`, name: made.name ?? name, notShared };
}

/** For tests: forget the permission and the loaded script. */
export function resetDriveForTests() {
  token = null;
  script = null;
}
