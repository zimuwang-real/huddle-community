import { HuddleError } from "@/lib/errors";
import { getHuman } from "@/lib/human";
import { addAttachment } from "@/services/attachments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const status: Partial<Record<HuddleError["code"], number>> = { not_member: 404, forbidden: 403, invalid: 400 };

/** The plan editor uploads a dropped, pasted or chosen file here (form field `file`). */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const human = await getHuman();
  if (!human) return Response.json({ error: "signed_out", message: "Sign in again to add files." }, { status: 401 });
  try {
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return Response.json({ error: "invalid", message: "No file was sent." }, { status: 400 });
    const saved = await addAttachment(human.actor, id, {
      name: file.name, type: file.type, bytes: new Uint8Array(await file.arrayBuffer()),
    });
    return Response.json(saved, { status: 201 });
  } catch (e) {
    if (e instanceof HuddleError && status[e.code]) {
      return Response.json({ error: e.code, message: e.message }, { status: status[e.code] });
    }
    throw e;
  }
}
