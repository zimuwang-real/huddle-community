import { HuddleError } from "@/lib/errors";
import { getHuman } from "@/lib/human";
import { addDriveFile, finishFileUpload, startFileUpload } from "@/services/files";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const status: Partial<Record<HuddleError["code"], number>> = { not_member: 404, not_found: 404, forbidden: 403, invalid: 400 };

/**
 * The page's Share a file form (src/components/ShareFile.tsx). Step "start" registers the file and
 * returns a signed upload link; the browser uploads straight to Storage; step "finish" lists it.
 * Step "drive" lists a file over 5 MB that the browser put in the person's Google Drive.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const human = await getHuman();
  if (!human) return Response.json({ error: "signed_out", message: "Sign in again to share files." }, { status: 401 });
  try {
    const body = (await req.json()) as { step?: string; name?: string; size?: number; type?: string; note?: string; file_id?: string; url?: string };
    if (body.step === "start") {
      const started = await startFileUpload(human.actor, {
        project_id: id, name: String(body.name ?? ""), size_bytes: Number(body.size) || undefined,
        content_type: body.type || undefined, note: body.note || undefined,
      });
      return Response.json(started, { status: 201 });
    }
    if (body.step === "drive") {
      const file = await addDriveFile(human.actor, {
        project_id: id, name: String(body.name ?? ""), size_bytes: Number(body.size) || 0,
        content_type: body.type || undefined, url: String(body.url ?? ""), note: body.note || undefined,
      });
      return Response.json(file, { status: 201 });
    }
    if (body.step === "finish" && body.file_id) return Response.json(await finishFileUpload(human.actor, body.file_id));
    return Response.json({ error: "invalid", message: "Unknown step." }, { status: 400 });
  } catch (e) {
    if (e instanceof HuddleError && status[e.code]) {
      return Response.json({ error: e.code, message: e.message }, { status: status[e.code] });
    }
    throw e;
  }
}
