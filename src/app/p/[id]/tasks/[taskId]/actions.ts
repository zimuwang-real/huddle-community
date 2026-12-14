"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireHuman } from "@/lib/human";
import { HuddleError } from "@/lib/errors";
import { postContribution } from "@/services/handoff";
import { contributionInput, isEvidenceLink, uuid } from "@/services/schemas";

export type ShareError = "invalid" | "changed" | "duplicate" | "failed" | "rate_limited" | null;

export async function shareWork(_previous: ShareError, form: FormData): Promise<ShareError> {
  const project = uuid.parse(form.get("project_id"));
  const task = uuid.parse(form.get("task_id"));
  const back = `/p/${project}`;
  const { actor } = await requireHuman(`${back}/tasks/${task}`);
  const link = String(form.get("link") ?? "").trim();
  if (link && !isEvidenceLink(link)) return "invalid";
  const source = form.get("source_id");
  if (source !== null && !uuid.safeParse(source).success) return "invalid";
  const input = contributionInput.safeParse({
    project_id: project, task_id: task, summary: form.get("summary"),
    based_on_version: Number(form.get("version")),
    next_step: String(form.get("next_step") ?? "").trim() || undefined,
    evidence: link ? [{ title: String(form.get("title") ?? "").trim() || link.slice(0, 120), url: link }] : [],
  });
  if (!input.success) return "invalid";

  let result;
  try {
    result = await postContribution(actor, input.data, { requireOpenTask: true, sourceId: source ? String(source) : undefined });
  } catch (e) {
    if (e instanceof HuddleError) {
      if (e.code === "not_found" || e.code === "not_member") return "changed";
      if (e.code === "conflict") return "duplicate";
      if (e.code === "rate_limited") return "rate_limited";
    }
    return "failed";
  }
  revalidatePath(back);
  redirect(`${back}#c-${result.contribution_id}`);
}
