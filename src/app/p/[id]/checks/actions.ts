"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { HuddleError } from "@/lib/errors";
import { requireHuman } from "@/lib/human";
import { postContribution } from "@/services/handoff";
import { addTaskNote } from "@/services/projects";
import { contributionInput, isEvidenceLink, uuid } from "@/services/schemas";
import { manageTaskCheck, type CheckAction } from "@/services/task-evidence";

const value = (form: FormData, field: string) => String(form.get(field) ?? "").trim();

function fail(path: string, error: unknown): never {
  const message = error instanceof HuddleError ? error.message : "Couldn’t save this change. Please try again.";
  redirect(`${path}?error=${encodeURIComponent(message)}`);
}

export async function shareFinding(form: FormData) {
  const projectId = uuid.parse(form.get("project_id"));
  const back = `/p/${projectId}`;
  const { actor } = await requireHuman(back);
  const title = value(form, "source_title");
  const url = value(form, "source_url");
  const input = contributionInput.safeParse({
    project_id: projectId, task_id: value(form, "task_id") || undefined,
    summary: value(form, "summary"), based_on_version: Number(form.get("version")),
    evidence: title || url ? [{ title: title || "Source", url: url || undefined }] : [],
  });
  if (!input.success || (url && !isEvidenceLink(url))) {
    fail(back, new HuddleError("invalid", "Write a finding and check that any source link is a full web address."));
  }
  let result;
  try {
    result = await postContribution(actor, input.data);
  } catch (e) { fail(back, e); }
  revalidatePath(back);
  redirect(`${back}#c-${result.contribution_id}`);
}

export async function flagTask(form: FormData) {
  const projectId = uuid.parse(form.get("project_id"));
  const back = `/p/${projectId}`;
  const { actor } = await requireHuman(back);
  let result;
  try {
    result = await addTaskNote(actor, uuid.parse(form.get("task_id")), value(form, "note"),
      uuid.parse(form.get("source_id")), projectId);
  } catch (e) { fail(back, e); }
  revalidatePath(back);
  redirect(`${back}/checks/${result.note_id}`);
}

export async function checkAction(form: FormData) {
  const projectId = uuid.parse(form.get("project_id"));
  const noteId = uuid.parse(form.get("note_id"));
  const path = `/p/${projectId}/checks/${noteId}`;
  const { actor } = await requireHuman(path);
  const action = value(form, "action");
  if (!["ask", "cancel", "review", "reopen"].includes(action)) fail(path, new HuddleError("invalid", "Unknown action."));
  try {
    await manageTaskCheck(actor, projectId, noteId, action as CheckAction);
  } catch (e) { fail(path, e); }
  revalidatePath(`/p/${projectId}`);
  revalidatePath(path);
  redirect(path);
}
