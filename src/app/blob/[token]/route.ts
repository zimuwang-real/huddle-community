import { fileStore, MAX_SHARED_BYTES, readBlob } from "@/lib/storage";
import { fileHeaders } from "@/services/attachments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Signed links for shared files kept in a folder on this computer (src/lib/storage.ts, local store only).
 * PUT uploads the file a start_file_upload link was made for; GET downloads it. The live site uses
 * Supabase Storage's own signed links instead, and this route answers 404 there.
 */
function claimFor(token: string, op: "put" | "get") {
  const store = fileStore();
  if (store?.kind !== "local") return null;
  const claim = readBlob(token);
  return claim && claim.op === op ? { store, claim } : null;
}

export async function PUT(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const found = claimFor((await params).token, "put");
  if (!found) return new Response("This upload link is wrong or has expired. Ask Huddle for a new one.", { status: 404 });
  if (Number(req.headers.get("content-length") ?? 0) > MAX_SHARED_BYTES) {
    return new Response("Huddle keeps files up to 5 MB.", { status: 413 });
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (req.body) {
    for await (const chunk of req.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > MAX_SHARED_BYTES) return new Response("Huddle keeps files up to 5 MB.", { status: 413 });
      chunks.push(chunk);
    }
  }
  if (size === 0) return new Response("The file is empty.", { status: 400 });
  if (await found.store.stat(found.claim.path)) return new Response("This file was already uploaded.", { status: 409 });
  await found.store.write(found.claim.path, Buffer.concat(chunks), found.claim.type ?? "application/octet-stream");
  return Response.json({ uploaded: true, size }, { status: 201 });
}

export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const found = claimFor((await params).token, "get");
  if (!found) return new Response("This download link is wrong or has expired. Ask Huddle for a new one.", { status: 404 });
  let bytes: Buffer;
  try {
    bytes = await found.store.read(found.claim.path);
  } catch {
    return new Response("No such file.", { status: 404 });
  }
  const { name = "file", type = "application/octet-stream", inline = false } = found.claim;
  return new Response(new Uint8Array(bytes), { headers: fileHeaders({ name, type, size: bytes.length, inline }) });
}
