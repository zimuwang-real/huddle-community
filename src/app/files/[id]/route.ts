import { HuddleError } from "@/lib/errors";
import { getHuman } from "@/lib/human";
import { fileHeaders, getAttachment, sharedFileLink, type StoredFile } from "@/services/attachments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * A project file, for its members. Images, PDFs and plain text open in the
 * browser; any other type downloads, and nothing served here can run scripts.
 * Shared files (kept in Storage) redirect to a short-lived signed link, and
 * files over 5 MB to the uploader's Google Drive.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const human = await getHuman();
  if (!human) return new Response("Sign in to see this file.", { status: 401 });
  let file: StoredFile;
  try {
    file = await getAttachment(human.actor, id);
  } catch (e) {
    if (e instanceof HuddleError && (e.code === "not_found" || e.code === "invalid")) {
      return new Response("No such file, or it isn't in any of your projects.", { status: 404 });
    }
    throw e;
  }
  if (file.driveUrl) {
    return new Response(null, { status: 302, headers: { location: file.driveUrl, "cache-control": "no-store" } });
  }
  if (file.storagePath) {
    try {
      return new Response(null, { status: 302, headers: { location: await sharedFileLink(file), "cache-control": "no-store" } });
    } catch (e) {
      if (e instanceof HuddleError) return new Response(e.message, { status: 503 });
      throw e;
    }
  }
  return new Response(new Uint8Array(file.data!), { headers: fileHeaders(file) });
}
