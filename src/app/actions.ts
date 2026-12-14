"use server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getHuman, requireHuman } from "@/lib/human";
import { HuddleError } from "@/lib/errors";
import { supabaseServer } from "@/lib/supabase/server";
import { saveAgentProfile, setProjectAgentLimit } from "@/services/agents";
import { answerDecision, closeDecision } from "@/services/decisions";
import { disconnectAgent } from "@/services/handoff";
import { createAgentKey, revokeAgentKey } from "@/services/keys";
import { clients, isClient } from "@/lib/mcp-clients";
import { connectPrompt } from "@/lib/connect-prompt";
import { env } from "@/lib/env";
import {
  addTaskNote, answerTakeover, answerTaskOffer, CHINESE_PLAN, createInvite, createProject, createTask, editTask, offerTask, requestTakeover,
  restorePlanVersion, savePlan, setTaskDue, setTaskState, withdrawSuggestion,
} from "@/services/projects";
import { isTimeZone, TZ_COOKIE, zonedTime } from "@/lib/due";
import { taskStates } from "@/services/schemas";
import {
  addContext, confirmPlan, discardPlanDraft, removeContext, reviewSuggestedTasks, answerMyTask, savePreferences, type TaskDecision,
} from "@/services/setup";
import { extractUploadText } from "@/lib/extract";
import { requestAgentWake, saveWakeup, stopWakeup } from "@/services/wakeups";
import { removeFile } from "@/services/files";

function fail(path: string, e: unknown): never {
  const msg = e instanceof HuddleError ? e.message : "Something went wrong. Please try again.";
  redirect(`${path}?error=${encodeURIComponent(msg)}`);
}

export async function createProjectAction(form: FormData) {
  const h = await requireHuman();
  let id: string;
  try {
    id = await createProject(h.actor, String(form.get("title") ?? ""), form.get("template") === "zh" ? CHINESE_PLAN : undefined);
  } catch (e) { fail("/", e); }
  // The shared layout lists projects, even during a client-side navigation.
  revalidatePath("/", "layout");
  redirect(`/p/${id}`);
}

export async function setProjectAgentLimitAction(form: FormData) {
  const projectId = String(form.get("project_id"));
  const path = `/p/${projectId}`;
  const h = await requireHuman(path);
  try {
    await setProjectAgentLimit(h.actor, projectId, String(form.get("agent_limit") ?? ""));
  } catch (e) { fail(path, e); }
  revalidatePath(path);
  redirect(`${path}#agent-access`);
}

export async function savePlanAction(form: FormData) {
  const projectId = String(form.get("project_id"));
  const h = await requireHuman(`/p/${projectId}`);
  // Always use the version the editor opened, even if a live refresh has since shown a newer one.
  const basedOn = Number(form.get("based_on"));
  if (!Number.isInteger(basedOn) || basedOn < 1) return { error: "Reload the plan to get its current version." };
  let version: number;
  try {
    version = await savePlan(h.actor, projectId, String(form.get("body") ?? ""), String(form.get("summary") ?? ""), basedOn);
  } catch (e) {
    // Keep the editor mounted on failure, especially when another teammate saved first.
    return { error: e instanceof HuddleError ? e.message : "Couldn’t save your plan. Please try again." };
  }
  revalidatePath(`/p/${projectId}`);
  return { version };
}

export async function restorePlanAction(form: FormData) {
  const projectId = String(form.get("project_id"));
  const back = `/p/${projectId}/plan`;
  const h = await requireHuman(back);
  let version: number;
  try {
    version = await restorePlanVersion(h.actor, projectId, Number(form.get("version")));
  } catch (e) { fail(back, e); }
  revalidatePath(`/p/${projectId}`);
  redirect(`${back}?v=${version}`);
}

export async function createTaskAction(form: FormData) {
  const projectId = String(form.get("project_id"));
  const h = await requireHuman(`/p/${projectId}`);
  try {
    await createTask(h.actor, projectId, {
      title: String(form.get("title") ?? ""),
      description: String(form.get("description") ?? ""),
      ownerMemberId: String(form.get("owner") ?? "") || undefined,
    });
  } catch (e) { fail(`/p/${projectId}`, e); }
  revalidatePath(`/p/${projectId}`);
  redirect(`/p/${projectId}#tasks`);
}

export async function setTaskStateAction(form: FormData) {
  const projectId = String(form.get("project_id"));
  const state = String(form.get("state"));
  const h = await requireHuman(`/p/${projectId}`);
  if (!(taskStates as readonly string[]).includes(state)) fail(`/p/${projectId}`, new HuddleError("invalid", "Unknown task state."));
  try {
    await setTaskState(h.actor, String(form.get("task_id")), state);
  } catch (e) { fail(`/p/${projectId}`, e); }
  revalidatePath(`/p/${projectId}`);
  redirect(`/p/${projectId}#tasks`);
}

/** Answer a decision an agent asked for: the chosen option and the typed note ("choice — note"), or whichever one was given. */
export async function answerDecisionAction(form: FormData) {
  const projectId = String(form.get("project_id"));
  const h = await requireHuman(`/p/${projectId}`);
  const answer = [form.get("choice"), form.get("answer")].map((v) => String(v ?? "").trim()).filter(Boolean).join(" — ");
  if (!answer) fail(`/p/${projectId}`, new HuddleError("invalid", "Pick an answer or write your own."));
  try {
    await answerDecision(h.actor, String(form.get("decision_id")), answer);
  } catch (e) { fail(`/p/${projectId}`, e); }
  revalidatePath(`/p/${projectId}`);
  redirect(`/p/${projectId}#needs-you`);
}

export async function disconnectAgentAction(form: FormData) {
  const clientId = String(form.get("client_id") ?? "");
  const h = await requireHuman("/connect");
  try {
    // Revoke the grant first so the app can't refresh into a new token.
    const supabase = await supabaseServer();
    const { error } = await supabase.auth.oauth.revokeGrant({ clientId });
    if (error) throw new HuddleError("invalid", "Couldn't disconnect that app. Please try again.");
    await disconnectAgent(h.actor, clientId);
  } catch (e) { fail("/connect", e); }
  revalidatePath("/connect");
  redirect("/connect?disconnected=1#apps");
}

export async function saveAgentProfileAction(form: FormData) {
  const page = "/agents/me";
  const h = await requireHuman(page);
  try {
    await saveAgentProfile(h.actor, {
      name: String(form.get("name") ?? ""),
      about: String(form.get("about") ?? ""),
      mode: String(form.get("mode") ?? ""),
      preferred_model: String(form.get("preferred_model") ?? ""),
      preferred_effort: String(form.get("preferred_effort") ?? ""),
    });
  } catch (e) { fail(page, e); }
  revalidatePath(page);
  redirect(`${page}?saved=1`);
}

export async function createInviteAction(form: FormData) {
  const projectId = String(form.get("project_id"));
  const h = await requireHuman(`/p/${projectId}`);
  let token: string;
  try {
    token = await createInvite(h.actor, projectId);
  } catch (e) { fail(`/p/${projectId}`, e); }
  redirect(`/p/${projectId}?invite=${encodeURIComponent(token)}#team`);
}

export async function addContextAction(form: FormData) {
  const projectId = String(form.get("project_id"));
  const h = await requireHuman(`/p/${projectId}`);
  try {
    const file = form.get("file");
    const pasted = String(form.get("content") ?? "");
    if (file instanceof File && file.size > 0) {
      if (pasted.trim()) throw new HuddleError("invalid", "Add a file or paste text, not both at once.");
      await addContext(h.actor, projectId, {
        title: String(form.get("title") ?? ""), fileName: file.name, content: await extractUploadText(file),
      });
    } else {
      await addContext(h.actor, projectId, { title: String(form.get("title") ?? ""), content: pasted });
    }
  } catch (e) { fail(`/p/${projectId}`, e); }
  // Save only skips both the team request and the uploader's optional scheduled task.
  if (form.get("planning") !== "skip") {
    try {
      await requestAgentWake(h.actor, projectId, "context_added");
    } catch (e) {
      // Rules may have changed while the person was editing. The brief itself is already safe.
      revalidatePath(`/p/${projectId}`);
      const why = e instanceof HuddleError ? e.message : "Huddle couldn’t confirm the planning request. Check its status before retrying.";
      fail(`/p/${projectId}`, new HuddleError("invalid", `Brief saved. ${why}`));
    }
  }
  revalidatePath(`/p/${projectId}`);
  redirect(`/p/${projectId}#context`);
}

/** "Ask my agent now": plan and suggest tasks from the current requirements. */
export async function askAgentToPlanAction(form: FormData) {
  const projectId = String(form.get("project_id"));
  const h = await requireHuman(`/p/${projectId}`);
  try {
    await requestAgentWake(h.actor, projectId, "asked");
  } catch (e) { fail(`/p/${projectId}`, e); }
  revalidatePath(`/p/${projectId}`);
  redirect(`/p/${projectId}#agent-plan`);
}

function failWakeup(e: unknown): never {
  const msg = e instanceof HuddleError ? e.message : "Something went wrong. Please try again.";
  redirect(`/connect?wake_error=${encodeURIComponent(msg)}#wake-ups`);
}

export async function saveWakeupAction(form: FormData) {
  const h = await requireHuman("/connect");
  try {
    await saveWakeup(h.actor, {
      url: String(form.get("fire_url") ?? ""), token: String(form.get("token") ?? ""),
      onUpload: form.get("wake_on_upload") === "on",
    });
  } catch (e) { failWakeup(e); }
  revalidatePath("/connect");
  redirect("/connect?wakeup=saved#wake-ups");
}

export async function stopWakeupAction() {
  const h = await requireHuman("/connect");
  try {
    await stopWakeup(h.actor);
  } catch (e) { failWakeup(e); }
  revalidatePath("/connect");
  redirect("/connect?wakeup=stopped#wake-ups");
}

export async function removeContextAction(form: FormData) {
  const projectId = String(form.get("project_id"));
  const h = await requireHuman(`/p/${projectId}`);
  try {
    await removeContext(h.actor, String(form.get("context_id")));
  } catch (e) { fail(`/p/${projectId}`, e); }
  revalidatePath(`/p/${projectId}`);
  redirect(`/p/${projectId}#context`);
}

export async function savePreferencesAction(form: FormData) {
  const projectId = String(form.get("project_id"));
  const h = await requireHuman(`/p/${projectId}`);
  try {
    await savePreferences(h.actor, projectId, {
      moreOf: String(form.get("more_of") ?? ""),
      lessOf: String(form.get("less_of") ?? ""),
      notes: String(form.get("notes") ?? ""),
    });
  } catch (e) { fail(`/p/${projectId}`, e); }
  revalidatePath(`/p/${projectId}`);
  redirect(`/p/${projectId}#preferences`);
}

export async function confirmPlanAction(form: FormData) {
  const projectId = String(form.get("project_id"));
  const h = await requireHuman(`/p/${projectId}`);
  try {
    await confirmPlan(h.actor, projectId, Number(form.get("draft")), String(form.get("body") ?? ""), String(form.get("summary") ?? ""));
  } catch (e) { fail(`/p/${projectId}`, e); }
  revalidatePath(`/p/${projectId}`);
  redirect(`/p/${projectId}#plan`);
}

export async function discardPlanDraftAction(form: FormData) {
  const projectId = String(form.get("project_id"));
  const h = await requireHuman(`/p/${projectId}`);
  try {
    await discardPlanDraft(h.actor, projectId, Number(form.get("draft")));
  } catch (e) { fail(`/p/${projectId}`, e); }
  revalidatePath(`/p/${projectId}`);
  redirect(`/p/${projectId}#plan`);
}

/** One form for all suggested tasks: fields are named `<field>:<task id>`. */
export async function reviewSuggestedTasksAction(form: FormData) {
  const projectId = String(form.get("project_id"));
  const h = await requireHuman(`/p/${projectId}`);
  // Each suggestion says Accept, Decline or Decide later; only the first two are saved.
  const decisions: TaskDecision[] = form.getAll("task_id").map(String)
    .filter((id) => ["accept", "decline"].includes(String(form.get(`choice:${id}`))))
    .map((id) => ({
      taskId: id,
      keep: form.get(`choice:${id}`) === "accept",
      title: String(form.get(`title:${id}`) ?? ""),
      description: String(form.get(`description:${id}`) ?? ""),
      ownerMemberId: String(form.get(`owner:${id}`) ?? "") || undefined,
    }));
  try {
    await reviewSuggestedTasks(h.actor, projectId, decisions);
  } catch (e) { fail(`/p/${projectId}`, e); }
  revalidatePath(`/p/${projectId}`);
  redirect(`/p/${projectId}#tasks`);
}

/** Accept or Decline on a "Suggested, waiting for you" row in For you. */
export async function answerMyTaskAction(form: FormData) {
  const projectId = String(form.get("project_id"));
  const h = await requireHuman(`/p/${projectId}`);
  try {
    await answerMyTask(h.actor, String(form.get("task_id") ?? ""), form.get("choice") === "accept");
  } catch (e) { fail(`/p/${projectId}`, e); }
  revalidatePath(`/p/${projectId}`);
  redirect(`/p/${projectId}#tasks`);
}

export type ConnectPromptState = { prompt?: string; error?: string };

/** Makes a fresh agent key and returns the prompt that carries it. The key is shown only this once. */
export async function createConnectPromptAction(_prev: ConnectPromptState): Promise<ConnectPromptState> {
  const h = await getHuman();
  if (!h) return { error: "Sign in first." };
  try {
    const { key } = await createAgentKey(h.actor);
    revalidatePath("/connect");
    return { prompt: connectPrompt(env.connectorUrl, key) };
  } catch (e) {
    return { error: e instanceof HuddleError ? e.message : "Something went wrong. Please try again." };
  }
}

// Settings-based clients receive their own revocable key, only after an explicit request.
export async function createClientKeyAction(client: string, expectedUser: string): Promise<{ key: string } | { error: string }> {
  const human = await getHuman();
  if (!human) return { error: "Sign in first." };
  if (human.actor.userId !== expectedUser) return { error: "Account changed. Reload this page before connecting." };
  if (!isClient(client)) return { error: "Choose an app." };
  try {
    const { key } = await createAgentKey(human.actor, clients[client].name);
    revalidatePath("/connect");
    return { key };
  } catch (e) {
    return { error: e instanceof HuddleError ? e.message : "Something went wrong. Please try again." };
  }
}

export async function revokeAgentKeyAction(form: FormData) {
  const h = await requireHuman("/connect");
  try {
    await revokeAgentKey(h.actor, String(form.get("key_id") ?? ""));
  } catch (e) { fail("/connect", e); }
  revalidatePath("/connect");
  redirect("/connect?disconnected=1#apps");
}

// ---------- due dates, hand-offs, withdrawn suggestions, closing team decisions ----------

async function onTask(form: FormData, fn: (h: Awaited<ReturnType<typeof requireHuman>>, taskId: string) => Promise<unknown>,
                      { saved = false } = {}) {
  const projectId = String(form.get("project_id"));
  const taskId = String(form.get("task_id") ?? "");
  const h = await requireHuman(`/p/${projectId}`);
  try {
    await fn(h, taskId);
  } catch (e) { fail(`/p/${projectId}`, e); }
  revalidatePath(`/p/${projectId}`);
  // Live check (Nov 18): a task edit saved with no sign it had; the page now says "Saved" on that task.
  redirect(saved && /^[0-9a-f-]{36}$/i.test(taskId) ? `/p/${projectId}?saved=${taskId}#task-${taskId}` : `/p/${projectId}#tasks`);
}

/**
 * A due date from the page's date and time fields, in the viewer's own time zone (run 6 F3: it was
 * saved as 23:59 UTC). No time means the end of that day; no date clears it.
 */
export async function setTaskDueAction(form: FormData) {
  const date = String(form.get("due") ?? "").trim();
  const time = String(form.get("due_time") ?? "").trim();
  const sent = String(form.get("tz") ?? "");
  const remembered = (await cookies()).get(TZ_COOKIE)?.value;
  const zone = isTimeZone(sent) ? sent : isTimeZone(remembered) ? remembered : "UTC";
  await onTask(form, (h, id) => {
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HuddleError("invalid", "Pick a date.");
    if (time && !/^\d{2}:\d{2}$/.test(time)) throw new HuddleError("invalid", "Pick a time, or leave it empty for the end of the day.");
    if (!date && time) throw new HuddleError("invalid", "Pick a date for that time.");
    return setTaskDue(h.actor, id, date ? zonedTime(date, time || "23:59", zone) : null);
  }, { saved: true });
}

/** Hand your task to a teammate or to anyone in the team ("anyone"), or take the offer back (no one chosen). */
export async function offerTaskAction(form: FormData) {
  const raw = String(form.get("to") ?? "");
  const anyone = raw === "anyone";
  await onTask(form, (h, id) => offerTask(h.actor, id, anyone ? null : raw || null, String(form.get("note") ?? "").trim() || undefined, anyone));
}

/** Ask to take over a teammate's task, take an unowned or open one, or take your request back (run 6 F2). */
export async function requestTakeoverAction(form: FormData) {
  await onTask(form, (h, id) => requestTakeover(h.actor, id, String(form.get("note") ?? "").trim() || undefined, form.get("cancel") === "1"));
}

/** The owner lets a teammate take the task over, or keeps it. */
export async function answerTakeoverAction(form: FormData) {
  await onTask(form, (h, id) => answerTakeover(h.actor, id, form.get("choice") === "accept"));
}

/** Anyone adds a short note to a task, such as an instructor's correction (run 6 F4). */
export async function addTaskNoteAction(form: FormData) {
  await onTask(form, (h, id) => addTaskNote(h.actor, id, String(form.get("note") ?? "")), { saved: true });
}

export async function answerTaskOfferAction(form: FormData) {
  await onTask(form, (h, id) => answerTaskOffer(h.actor, id, form.get("choice") === "accept"));
}

/** The owner (or the suggester, while it's undecided) edits a task's title and details (run 5 F5). */
export async function editTaskAction(form: FormData) {
  await onTask(form, (h, id) => editTask(h.actor, {
    task_id: id, title: String(form.get("title") ?? ""), description: String(form.get("description") ?? ""),
  }), { saved: true });
}

export async function withdrawSuggestionAction(form: FormData) {
  await onTask(form, (h, id) => withdrawSuggestion(h.actor, id));
}

/**
 * The asker or a project owner closes a whole-team or group decision with the answers so far; the
 * asker or the person it's for withdraws a one-person one (run 5 F3). From the Needs you card the
 * answer box doubles as the reason.
 */
export async function closeDecisionAction(form: FormData) {
  const projectId = String(form.get("project_id"));
  const h = await requireHuman(`/p/${projectId}`);
  const reason = String(form.get("reason") ?? form.get("answer") ?? "").trim().slice(0, 500) || undefined;
  try {
    await closeDecision(h.actor, String(form.get("decision_id") ?? ""), reason);
  } catch (e) { fail(`/p/${projectId}`, e); }
  revalidatePath(`/p/${projectId}`);
  redirect(`/p/${projectId}#needs-you`);
}

export async function removeFileAction(form: FormData) {
  const h = await requireHuman();
  const projectId = String(form.get("project_id") ?? "");
  try {
    await removeFile(h.actor, String(form.get("file_id") ?? ""));
  } catch (e) { fail(`/p/${projectId}`, e); }
  revalidatePath(`/p/${projectId}`);
}
