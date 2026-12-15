import { withActor, type Actor, type Tx } from "@/lib/db";
import { HuddleError } from "@/lib/errors";
import { myMemberId } from "./projects";

// Wake-ups (M2-2): when a person adds course requirements, or presses "Ask my
// agent now", Huddle starts their Claude scheduled task through its API
// trigger. The run uses the Huddle connector to draft the plan and suggest
// tasks. Each request is recorded per project so the page can show it, and
// agents without wake-ups hear about it from the briefing in their next session.
// Docs: https://platform.claude.com/docs/en/api/claude-code/routines-fire

export const FIRE_URL = /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/trig_[A-Za-z0-9]{6,80}\/fire$/;
export const TOKEN = /^sk-ant-oat01-[A-Za-z0-9_-]{20,250}$/;

/** The saved prompt people paste into their scheduled task. Huddle's fire text only names the project. */
export const ROUTINE_PROMPT = [
  "You are my agent for my group projects on Huddle. Huddle starts this task when my team needs a plan or tasks.",
  "The run's message from Huddle names a project id. For that project, using the Huddle connector:",
  "1. Call whats_new and get_project, and read the course requirements and context with get_project_context.",
  "Stop if access is paused or read-only. Tell your person that this run could not update the project.",
  "When answering team_asked_for_a_plan, include its planning_ref on your first plan or task write only.",
  "2. If the plan is still the blank template or missing what the requirements ask for, write it with update_plan (or draft_plan while the project is being set up). Quote the assignment's rules and AI policy word for word.",
  "3. Suggest who does what with suggest_tasks, matching each person's preferences. Don't repeat tasks that already exist.",
  "4. If something only the team can decide blocks the plan, ask with request_human instead of guessing.",
  "Work only in Huddle: don't change files or repositories. Finish with mark_read.",
].join("\n");

export type FireResult = { status: "started" | "failed" | "not_set_up" | "off"; sessionUrl?: string; error?: string };
type Fetch = typeof fetch;
let fetchImpl: Fetch = (...args) => fetch(...args);

/** Tests only: replace the network call. */
export function setWakeFetchForTests(f: Fetch | null) {
  fetchImpl = f ?? ((...args) => fetch(...args));
}

export async function getMyWakeup(actor: Actor) {
  return withActor(actor, async (tx) => {
    const [row] = await tx`
      select fire_url, wake_on_upload, enabled, created_at, last_fired_at, last_session_url, last_error
      from run_triggers where user_id = ${actor.userId}`;
    return row ?? null;
  });
}

export async function saveWakeup(actor: Actor, input: { url: string; token: string; onUpload: boolean }) {
  if (actor.via !== "human") throw new HuddleError("forbidden", "Only you, signed in on the page, can set up wake-ups.");
  const url = input.url.trim(), token = input.token.trim();
  if (!FIRE_URL.test(url)) {
    throw new HuddleError("invalid", "Paste the Fire URL from your scheduled task's API trigger. It starts with https://api.anthropic.com/v1/claude_code/routines/");
  }
  if (token && !TOKEN.test(token)) {
    throw new HuddleError("invalid", "That doesn't look like a scheduled task token. It starts with sk-ant-oat01-");
  }
  await withActor(actor, async (tx) => {
    const [had] = await tx`select 1 from run_triggers where user_id = ${actor.userId}`;
    if (!token && !had) throw new HuddleError("invalid", "Paste the token you generated for the API trigger.");
    await tx`select save_agent_wakeup(${url}, ${token || null}, ${input.onUpload})`;
  });
}

export async function stopWakeup(actor: Actor) {
  if (actor.via !== "human") throw new HuddleError("forbidden", "Only you, signed in on the page, can stop wake-ups.");
  await withActor(actor, async (tx) => { await tx`select stop_agent_wakeup()`; });
}

/** POSTs to the scheduled task. Never throws: a failure is recorded and shown, not raised. */
async function fire(url: string, token: string, projectId: string): Promise<FireResult> {
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "anthropic-version": "2023-06-01", "Content-Type": "application/json" },
      // Fixed text only: never what teammates wrote (LLD: wake-ups send a fixed check-in request).
      body: JSON.stringify({ text: `Huddle project id: ${projectId}. The team is waiting for a plan and suggested tasks.` }),
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) {
      const body = (await res.json().catch(() => ({}))) as { claude_code_session_url?: string };
      const sessionUrl = body.claude_code_session_url;
      return { status: "started", sessionUrl: sessionUrl?.startsWith("https://claude.ai/") ? sessionUrl : undefined };
    }
    const reason =
      res.status === 401 ? "Claude didn't accept the token. Make a new one in your scheduled task and paste it here." :
      res.status === 403 ? "Your Claude plan can't start scheduled tasks (they need Pro or above)." :
      res.status === 404 ? "Claude couldn't find that scheduled task. It may have been deleted." :
      res.status === 429 ? "Your scheduled task was started too often this hour. Try again later." :
      res.status === 400 ? "Claude refused the request. The scheduled task may be paused." :
      `Claude answered with error ${res.status}. Try again in a minute.`;
    return { status: "failed", error: reason };
  } catch {
    return { status: "failed", error: "Couldn't reach Claude. Try again in a minute." };
  }
}

/**
 * Asks an agent to draft the plan and suggest tasks for a project, and starts
 * the person's own scheduled task if they set one up. `reason` is
 * "context_added" after an upload (only fires if they chose that) or "asked".
 * Returns null when a request a moment ago already covers it.
 */
export async function requestAgentWake(actor: Actor, projectId: string, reason: "context_added" | "asked"): Promise<FireResult | null> {
  if (actor.via !== "human") throw new HuddleError("forbidden", "Only people ask agents to plan, on the project page.");
  const asked = await withActor(actor, async (tx) => {
    // The page acts as a person, but starting their agent needs both permissions.
    const [access] = await tx`select effective_agent_mode(${projectId}) as mode`;
    if (!access.mode) throw new HuddleError("not_member", "You are not a member of this project.");
    if (access.mode !== "active") {
      throw new HuddleError("forbidden", "No agent was asked to plan. Planning requires Active access in both this project and My agent.");
    }
    const [{ id }] = await tx`select request_agent_wake(${projectId}, ${reason}) as id`;
    if (!id) return null;
    const [w] = await tx`select * from my_agent_wakeup()`;
    return { id: id as string, wakeup: w as { fire_url: string; token: string; wake_on_upload: boolean } | undefined };
  });
  if (!asked) return null;
  const { id, wakeup } = asked;
  const result: FireResult =
    !wakeup ? { status: "not_set_up" } :
    reason === "context_added" && !wakeup.wake_on_upload ? { status: "off" } :
    await fire(wakeup.fire_url, wakeup.token, projectId);
  await withActor(actor, async (tx) => {
    await tx`select record_agent_wake(${id}, ${result.status}, ${result.sessionUrl ?? null}, ${result.error ?? null})`;
  });
  return result;
}

export interface WakeRequest {
  id: string; reason: string; created_at: Date; fire_status: string | null; session_url: string | null;
  error: string | null; done_at: Date | null; requested_by_me: boolean; requested_by_name: string; done_by_name: string | null;
}

/** The project's newest request, for the page: waiting, started, failed or done. */
export async function latestWakeRequest(tx: Tx, projectId: string, me: string): Promise<WakeRequest | null> {
  const [row] = await tx<WakeRequest[]>`
    select r.id, r.reason, r.created_at, r.fire_status, r.session_url, r.error, r.done_at,
           r.requested_by = ${me} as requested_by_me, member_label(m.id, true) as requested_by_name, member_label(dm.id, true) as done_by_name
    from wake_requests r
    join project_members m on m.id = r.requested_by join profiles pr on pr.id = m.user_id
    left join project_members dm on dm.id = r.done_by left join profiles dp on dp.id = dm.user_id
    where r.project_id = ${projectId} and r.cancelled_at is null
      and (r.done_at is not null or r.created_at > now() - interval '7 days')
    order by r.created_at desc limit 1`;
  return row ?? null;
}

/** Only the current transaction can answer this specific request. */
export async function linkPlanningReply(tx: Tx, ref?: string) {
  if (ref) await tx`select set_config('huddle.planning_ref', ${ref}, true)`;
}

/** Open requests younger than a week, for the agent's briefing and whats_new. */
export async function openWakeRequests(tx: Tx, projectId: string, since?: number) {
  return tx<{ id: string; reason: string; created_at: Date; requested_by_name: string; planning_ref: string }[]>`
    select r.id, r.reason, r.created_at, member_label(m.id, true) as requested_by_name,
           (select planning_reference(${projectId})) as planning_ref
    from wake_requests r join project_members m on m.id = r.requested_by join profiles pr on pr.id = m.user_id
    where r.project_id = ${projectId} and r.done_at is null and r.cancelled_at is null
      and r.created_at > now() - interval '7 days' and effective_agent_mode(${projectId}) = 'active'
      and ${since === undefined ? tx`true` : tx`exists (
        select 1 from events e where e.subject_id = r.id and e.type = 'agent_wake_requested' and e.id > ${since})`}
    order by r.created_at`;
}

/** For the page: the newest request, if the caller is a member. */
export async function projectWakeStatus(actor: Actor, projectId: string) {
  return withActor(actor, async (tx) => latestWakeRequest(tx, projectId, await myMemberId(tx, projectId)));
}
