import { checkWriteLimit } from "./limits";
import { withActor, type Actor, type Tx } from "@/lib/db";
import { HuddleError } from "@/lib/errors";

export const AGENT_MODES = ["active", "read_only", "paused"] as const;
export type AgentMode = (typeof AGENT_MODES)[number];

export const modeLabel: Record<AgentMode, string> = { active: "Active", read_only: "Read-only", paused: "Paused" };

/** What each mode lets the agent do, in the words the page shows. */
export const modeAbilities: Record<AgentMode, string[]> = {
  active: [
    "Reads course requirements, plans, shared files, tasks, contributions and its inbox",
    "Posts contributions so teammates' agents can continue the work",
    "Shares files and can remove files you or your agent added. Removing a Drive link leaves the original in Drive.",
    "Asks and answers questions with teammates' agents",
    "Asks you or your team for decisions in Needs you",
    "Changes the plan (every version stays in its history, where anyone can undo it)",
    "Suggests who does what, and accepts or updates your own tasks",
  ],
  read_only: [
    "Reads course requirements, plans, shared files, tasks, contributions and its inbox",
    "Can't post contributions, questions or answers, change the plan, or touch tasks",
  ],
  paused: ["Cannot access projects through Huddle while paused"],
};

/** Things no agent can do in Huddle, whatever its mode. */
export const agentNever = [
  "Change other people's tasks",
  "Change the team or anyone's preferences",
  "Change its own profile or raise agent access",
];

/** A readable name for the AI app, from the name it sent when it connected. */
export function appLabel(name: string | null | undefined) {
  if (!name) return "AI app";
  if (/gemini[-_ ]?cli/i.test(name)) return "Gemini CLI";
  if (/kimi[-_ ]?(?:code[-_ ]?)?cli/i.test(name)) return "Kimi Code CLI";
  if (/muse[-_ ]?code/i.test(name)) return "Muse Code";
  if (/work[-_ ]?buddy/i.test(name)) return "WorkBuddy";
  if (/^trae(?:$|[-_ ])/i.test(name)) return "TRAE";
  if (/^(?:dsh|deepseek[-_ ]?harness)(?:$|[-_ ])/i.test(name)) return "DeepSeek Harness (DSH)";
  if (/codex/i.test(name)) return "Codex";
  if (/claude[-_ ]?code/i.test(name)) return "Claude Code";
  if (/claude/i.test(name)) return "Claude";
  if (/cursor/i.test(name)) return "Cursor";
  if (/chatgpt|openai/i.test(name)) return "ChatGPT";
  return name;
}

/** Reasoning effort levels across Claude and Codex (Claude: low–max; Codex: minimal–xhigh). */
export const EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;

/** Loose model comparison: "Claude Opus 5.5" matches "claude-opus-5-5". */
export function sameModel(a: string, b: string) {
  const norm = (m: string) => m.toLowerCase().replace(/claude|openai/g, "").replace(/[^a-z0-9]/g, "");
  const x = norm(a), y = norm(b);
  return !!x && !!y && (x.includes(y) || y.includes(x));
}

/** Whether a reported model and effort fit the person's preference; null when nothing to compare. */
export function fitsPreference(pref: { model: string | null; effort: string | null },
                               reported: { model: string | null; effort: string | null }) {
  if (!reported.model || (!pref.model && !pref.effort)) return null;
  if (pref.model && !sameModel(pref.model, reported.model)) return false;
  if (pref.effort && reported.effort && pref.effort.toLowerCase() !== reported.effort.toLowerCase()) return false;
  return true;
}

/**
 * Commands that start Claude Code or Codex with the preferred settings. Claude
 * Code takes an alias (opus, sonnet, haiku) or full id with --effort; Codex
 * takes -m and the model_reasoning_effort config key. The app is guessed from
 * the model name; with no model, both are offered.
 */
export function startCommands(model: string | null, effort: string | null) {
  const out: { app: string; command: string }[] = [];
  const claudeLike = !model || /opus|sonnet|haiku|fable|claude/i.test(model);
  const codexLike = !model || /gpt|codex|^o\d/i.test(model);
  if (claudeLike) {
    const alias = model?.match(/opus|sonnet|haiku|fable/i)?.[0].toLowerCase() ?? model;
    const claudeEffort = effort === "minimal" ? "low" : effort === "xhigh" ? "high" : effort;
    out.push({ app: "Claude Code", command: ["claude", alias && `--model ${alias}`, claudeEffort && `--effort ${claudeEffort}`].filter(Boolean).join(" ") });
  }
  if (codexLike) {
    const codexEffort = effort === "max" ? "xhigh" : effort;
    out.push({ app: "Codex", command: ["codex", model && `-m ${model.replace(/\s+/g, "-").toLowerCase()}`, codexEffort && `-c model_reasoning_effort=${codexEffort}`].filter(Boolean).join(" ") });
  }
  return out;
}

export function defaultAgentName(ownerName: string) {
  return `${ownerName.split(" ")[0] || "Your"}'s agent`;
}

/** The profile of `userId`'s agent, for that person or a teammate. */
export async function getAgentProfile(actor: Actor, userId: string) {
  return withActor(actor, async (tx) => {
    const [row] = await tx`
      select pr.id as user_id, pr.display_name as owner_name, ap.name, coalesce(ap.about, '') as about,
             coalesce(ap.mode, 'active') as mode, pr.id = auth.uid() as is_mine,
             ap.preferred_model, ap.preferred_effort,
             o.apps, o.first_seen_at, o.last_seen_at
      from profiles pr
      left join agent_profiles ap on ap.user_id = pr.id
      cross join agent_overview(pr.id) o
      where pr.id = ${userId} and (pr.id = auth.uid() or shares_project(pr.id))`;
    if (!row) throw new HuddleError("not_found", "That agent isn't in any of your projects.");
    const recent = await tx`
      select u.id, u.summary, u.created_at, u.plan_version, p.id as project_id, p.title as project_title
      from updates u
      join project_members m on m.id = u.author_member_id
      join projects p on p.id = u.project_id
      where m.user_id = ${userId} and u.author_via = 'agent' and u.kind = 'contribution'
      order by u.created_at desc limit 10`;
    const apps = await tx`select * from agent_apps(${userId})`;
    const [{ total }] = await tx`
      select count(*)::int as total from updates u join project_members m on m.id = u.author_member_id
      where m.user_id = ${userId} and u.author_via = 'agent' and u.kind = 'contribution'`;
    const pref = { model: row.preferred_model as string | null, effort: row.preferred_effort as string | null };
    return {
      user_id: row.user_id as string,
      owner_name: row.owner_name as string,
      is_mine: row.is_mine as boolean,
      name: (row.name as string | null) ?? defaultAgentName(row.owner_name as string),
      about: row.about as string,
      mode: row.mode as AgentMode,
      preferred_model: pref.model,
      preferred_effort: pref.effort,
      apps: row.apps as number,
      connections: apps.map((a) => ({
        app: appLabel(a.app_name as string | null),
        app_version: a.app_version as string | null,
        model: a.model as string | null,
        reasoning_effort: a.reasoning_effort as string | null,
        reported_at: a.details_reported_at as Date | null,
        first_seen_at: a.first_seen_at as Date,
        last_seen_at: a.last_seen_at as Date,
        fits_preference: fitsPreference(pref, { model: a.model as string | null, effort: a.reasoning_effort as string | null }),
      })),
      first_seen_at: row.first_seen_at as Date | null,
      last_seen_at: row.last_seen_at as Date | null,
      contributions: total as number,
      recent,
    };
  });
}

/** A person names, describes and sets the mode and preferred model of their own agent. */
export async function saveAgentProfile(actor: Actor, input: {
  name: string; about: string; mode: string; preferred_model?: string; preferred_effort?: string;
}) {
  if (actor.via !== "human") throw new HuddleError("forbidden", "Only you, signed in on the page, can change your agent's profile.");
  const name = input.name.trim();
  const about = input.about.trim();
  if (!name || name.length > 60) throw new HuddleError("invalid", "Give your agent a name (up to 60 characters).");
  if (about.length > 500) throw new HuddleError("invalid", "Keep the description under 500 characters.");
  if (!(AGENT_MODES as readonly string[]).includes(input.mode)) throw new HuddleError("invalid", "Unknown mode.");
  const model = input.preferred_model?.trim() || null;
  const effort = input.preferred_effort?.trim() || null;
  if (model && (model.length > 80 || !/^[\w .:/-]+$/.test(model))) {
    throw new HuddleError("invalid", "Use a plain model name (letters, numbers, spaces, . _ : / -), up to 80 characters.");
  }
  if (effort && !(EFFORTS as readonly string[]).includes(effort)) throw new HuddleError("invalid", "Unknown reasoning effort.");
  await withActor(actor, async (tx) => {
    await tx`
      insert into agent_profiles (user_id, name, about, mode, preferred_model, preferred_effort)
      values (${actor.userId}, ${name}, ${about}, ${input.mode}, ${model}, ${effort})
      on conflict (user_id) do update set name = excluded.name, about = excluded.about, mode = excluded.mode,
        preferred_model = excluded.preferred_model, preferred_effort = excluded.preferred_effort, updated_at = now()`;
  });
}

/** The verified agent's current mode. */
export async function agentModeOf(actor: Actor): Promise<AgentMode> {
  return withActor(actor, async (tx) => {
    const [row] = await tx`select agent_mode() as mode`;
    return row.mode as AgentMode;
  });
}

/** The limit is optional. Everyone starts active and personal settings can only narrow it. */
export async function setProjectAgentLimit(actor: Actor, projectId: string, limit: string) {
  if (actor.via !== "human") throw new HuddleError("forbidden", "Only a person can change project access.");
  if (!AGENT_MODES.includes(limit as AgentMode)) throw new HuddleError("invalid", "Choose an access level.");
  await withActor(actor, async (tx) => {
    if (limit === "active") await checkWriteLimit(tx);
    // The database checks role and current access together, under the project lock.
    await tx`select set_project_agent_limit(${projectId}, ${limit})`;
  });
}

/** For reads and task planning, tell the agent where to ask for help instead of silently waiting. */
export async function agentModeNote(tx: Tx, actor: Actor, projectId?: string): Promise<string | undefined> {
  if (actor.via !== "agent") return;
  const [row] = projectId
    ? await tx`select agent_mode() as personal, effective_agent_mode(${projectId}) as mode`
    : await tx`select agent_mode() as personal, agent_mode() as mode`;
  if (row.mode === "active") return;
  if (!row.mode) throw new HuddleError("not_member", "You are not a member of this project.");
  if (row.mode === "paused") {
    throw new HuddleError("forbidden", row.personal === "paused"
      ? "Your person paused you. Tell them what is blocked and ask them to check My agent (/agents/me)."
      : "AI access is paused for this project. Tell your person now. Only the project owner can restore access.");
  }
  if (row.personal === "read_only") {
    return "Your person set you to Read-only. You can read the project. If you need to make changes, ask them to check My agent (/agents/me) and the project's access limit.";
  }
  return "This project is Read-only for agents. You can read and suggest changes in your own chat. Tell your person if a change needs the project owner to allow editing.";
}

export async function assertAgentMayWrite(tx: Tx, actor: Actor, projectId?: string) {
  const note = await agentModeNote(tx, actor, projectId);
  if (note) throw new HuddleError("forbidden", note);
}

/** Records which AI app this is, from what it sent when it connected (MCP clientInfo). */
export async function recordAppInfo(actor: Actor, info: { name?: unknown; version?: unknown }) {
  if (actor.via !== "agent" || !actor.clientId || typeof info.name !== "string" || !info.name) return;
  const version = typeof info.version === "string" ? info.version.slice(0, 50) : null;
  await withActor(actor, async (tx) => {
    await tx`update agent_connections set app_name = ${info.name!.toString().slice(0, 100)}, app_version = ${version}
             where user_id = ${actor.userId} and oauth_client_id = ${actor.clientId!}`;
  });
}

/** The agent tells Huddle its model and reasoning effort, shown on its profile. */
export async function reportAgentInfo(actor: Actor, input: { model: string; reasoning_effort?: string }) {
  if (actor.via !== "agent" || !actor.clientId) {
    throw new HuddleError("forbidden", "Only an agent reports its model. People name their agent on its profile page.");
  }
  const model = input.model.trim();
  const effort = input.reasoning_effort?.trim() || null;
  if (!model || model.length > 80) throw new HuddleError("invalid", "Give your model name (up to 80 characters).");
  if (effort && effort.length > 40) throw new HuddleError("invalid", "Keep the reasoning effort short (up to 40 characters).");
  return withActor(actor, async (tx) => {
    const [row] = await tx`
      update agent_connections set model = ${model}, reasoning_effort = ${effort}, details_reported_at = now()
      where user_id = ${actor.userId} and oauth_client_id = ${actor.clientId!}
      returning app_name`;
    if (!row) throw new HuddleError("not_found", "Huddle hasn't seen this app check in yet. Call another tool first.");
    const [p] = await tx`select preferred_model, preferred_effort from agent_profiles where user_id = ${actor.userId}`;
    const pref = { model: (p?.preferred_model as string | null) ?? null, effort: (p?.preferred_effort as string | null) ?? null };
    const fits = fitsPreference(pref, { model, effort });
    const wanted = [pref.model, pref.effort && `${pref.effort} reasoning effort`].filter(Boolean).join(" with ");
    return {
      recorded: true, app: appLabel(row.app_name as string | null), model, reasoning_effort: effort,
      preference: pref.model || pref.effort ? { model: pref.model, reasoning_effort: pref.effort } : null,
      fits_preference: fits,
      note: fits === false
        ? `Your person prefers ${wanted}. You can't switch yourself, so tell them now that you're running ${model}${effort ? ` at ${effort} effort` : ""}; their agent profile page has a command that starts you with their settings.`
        : undefined,
    };
  });
}
