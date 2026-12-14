import { HuddleError } from "@/lib/errors";
import { getHuman } from "@/lib/human";
import { projectActivity } from "@/services/projects";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The project page polls this to know when to re-render (see LiveRefresh). */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const headers = { "cache-control": "no-store" };
  const human = await getHuman();
  if (!human) return Response.json({ error: "signed_out" }, { status: 401, headers });
  try {
    return Response.json({ marker: await projectActivity(human.actor, id) }, { headers });
  } catch (e) {
    if (e instanceof HuddleError && (e.code === "not_member" || e.code === "invalid")) {
      return Response.json({ error: "not_found" }, { status: 404, headers });
    }
    throw e;
  }
}
