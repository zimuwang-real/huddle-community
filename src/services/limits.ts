import type { Tx } from "@/lib/db";
import { HuddleError } from "@/lib/errors";

// Per person, counting their own changes and their agent's, across projects.
export const WRITES_PER_MINUTE = 60;
export const WRITES_PER_DAY = 600;

/**
 * Refuses a new change once the person (or their agent) has made too many
 * recently. Every change appends an event, so events are the count.
 * Call inside the write's transaction, after any duplicate-retry check.
 */
export async function checkWriteLimit(tx: Tx) {
  const [n] = await tx`
    select count(*) filter (where e.at > now() - interval '1 minute')::int as minute, count(*)::int as day
    from events e join project_members m on m.id = e.actor_member_id
    where m.user_id = auth.uid() and e.at > now() - interval '1 day'`;
  if (n.minute >= WRITES_PER_MINUTE) {
    throw new HuddleError("rate_limited", `That's ${WRITES_PER_MINUTE} changes in the last minute, the most Huddle allows. Wait a minute and try again.`);
  }
  if (n.day >= WRITES_PER_DAY) {
    throw new HuddleError("rate_limited", `That's ${WRITES_PER_DAY} changes in the last day, the most Huddle allows. Try again tomorrow.`);
  }
}
