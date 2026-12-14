import { withActor } from "@/lib/db";
import { agentModeOf } from "@/services/agents";
import { briefing } from "@/services/briefing";
import { actorForKey, isAgentKey } from "@/services/keys";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * What's waiting in Huddle, for the hook script an agent app runs at the start
 * of a session and before prompts. The
 * body is plain text the app puts in front of its agent, empty when nothing is
 * new; `x-huddle-marker` is the `since` to send next time. Unlike /mcp, a
 * request here isn't a check-in teammates can see: the hook runs in every
 * session, Huddle-related or not.
 */
export async function GET(req: Request) {
  const match = /^Bearer\s+(.+)$/i.exec(req.headers.get("authorization") ?? "");
  const token = match?.[1].trim() ?? "";
  // Hooks run outside the app's own connection, so they can only use a personal key.
  if (!isAgentKey(token)) return new Response("", { status: 401 });
  let actor;
  try {
    actor = await actorForKey(token);
  } catch {
    return new Response("", { status: 401 }); // revoked: the hook goes quiet
  }

  const raw = new URL(req.url).searchParams.get("since");
  const since = raw && /^\d{1,15}$/.test(raw) ? Number(raw) : undefined;
  const paused = (await agentModeOf(actor)) === "paused";
  const result = paused
    ? await withActor(actor, async (tx) => {
        const [row] = await tx`select agent_briefing_marker() as marker`;
        return { text: "", marker: row.marker };
      })
    : await briefing(actor, since);
  return new Response(result.text, {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "x-huddle-marker": String(result.marker),
      "cache-control": "no-store",
    },
  });
}
