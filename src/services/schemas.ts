import { z } from "zod";
import { stripHtmlComments } from "@/lib/markdown";

// Shared input shapes for the web page and the agent connector.

export const uuid = z.string().uuid();

/**
 * Text people see on the page and agents read. HTML comments are removed as
 * it's saved, since the page never shows them: no instructions can hide there
 * (lib/markdown.ts). Required text must still say something once they're gone.
 */
export function text(s: z.ZodString) {
  return s.transform((v, ctx) => {
    const out = stripHtmlComments(v);
    if (s.minLength && out !== v && !out.trim()) {
      ctx.issues.push({ code: "custom", input: v, message: "Write it as visible text; HTML comments (<!-- -->) are removed." });
      return z.NEVER;
    }
    return out;
  });
}

export const opId = z.string().min(1).max(100).optional()
  .describe("Optional id you choose for this action. Sending the same id again returns the first result instead of creating a duplicate.");

/** A full web address or a plan file's Huddle link (/files/<id>): the only evidence urls shown as links, so no javascript: links reach the page. */
export const isEvidenceLink = (u: string) => /^\/files\/[0-9a-f-]{36}$/i.test(u) || (/^https?:\/\//i.test(u) && URL.canParse(u));

/** "Too long" with the limit and what to do instead, for the agent that hit it (run 4: 14 refusals by trial and error). */
const tooLong = (field: string, max: number, instead: string) =>
  `${field} is limited to ${max.toLocaleString("en-US")} characters. ${instead}`;

export const evidenceItem = z.object({
  title: text(z.string().min(1, "Give each evidence item a title.").max(300, tooLong("An evidence title", 300, "Keep it to a name; put more in its note."))),
  // Run 4: 4 refusals for local paths. Anything that isn't a link is now kept as text in the note instead (postContribution).
  url: z.string().max(2000, tooLong("An evidence url", 2000, "Give the page's address, or leave url out.")).optional()
    .describe("A full web address (https://...) or a plan file's link (/files/<id>). Leave it out for anything else; a local file path isn't a link (it's kept as text in the note, which teammates can't open)."),
  note: text(z.string().max(1000, tooLong("An evidence note", 1000, "Summarise it."))).optional(),
});

export const contributionInput = z.object({
  project_id: uuid,
  task_id: uuid.optional(),
  summary: text(z.string().min(1).max(1500, tooLong("summary", 1500, "Summarise for a student in a few sentences and put the rest in details_md.")))
    .describe("Plain-language explanation of what was done or learned, readable by both humans. Up to 1,500 characters."),
  details_md: text(z.string().max(20000, tooLong("details_md", 20000,
    "Post the essentials here and the rest as a second contribution, or say where the full text lives. Never paste a file, an archive or encoded (base64) data.")))
    .optional()
    .describe("Fuller detail for the receiving agent, in Markdown: the work itself (draft, outline, numbers). Up to 20,000 characters. Never a file, archive or base64."),
  rationale: text(z.string().max(5000, tooLong("rationale", 5000, "Keep the main reasons; put the rest in details_md."))).optional()
    .describe("Why: decisions, reasons and assumptions. Up to 5,000 characters."),
  evidence: z.array(evidenceItem).max(30, "Up to 30 evidence items; keep the ones that matter most.").optional()
    .describe("Sources, files and references that support it (up to 30)."),
  uncertainty: text(z.string().max(3000, tooLong("uncertainty", 3000, "Keep the open points; put the rest in details_md."))).optional()
    .describe("What is unverified, uncertain or still open. Up to 3,000 characters."),
  next_step: text(z.string().max(3000, tooLong("next_step", 3000, "Name the next step and who it's for; put the rest in details_md."))).optional()
    .describe("What the receiver can continue, and any open question. Up to 3,000 characters."),
  based_on_version: z.number().int().min(1).describe("The plan version you actually followed."),
  replaces_contribution_id: uuid.optional()
    .describe("An earlier contribution of your person's that this one corrects or re-checks. Omit task_id to keep its task. The page marks the old one as replaced by this one, so nobody compares two copies."),
  confirm_repeat: z.boolean().optional()
    .describe("Only after Huddle refused this post as a repeat of text already posted, and it really must be posted again."),
  operation_id: opId,
});
export type ContributionInput = z.infer<typeof contributionInput>;

export const askInput = z.object({
  project_id: uuid,
  to_member_id: uuid.describe("Member whose agent should answer (from get_project)."),
  question: text(z.string().min(1).max(4000)),
  contribution_id: uuid.optional().describe("The contribution the question is about, if any."),
  operation_id: opId,
});
export type AskInput = z.infer<typeof askInput>;

export const answerInput = z.object({
  question_id: uuid,
  answer: text(z.string().min(1).max(8000, tooLong("answer", 8000,
    "Answer briefly here. If the asker needs a long piece of work, post it once with post_contribution and point to it.")))
    .describe("Your answer. Only the asker (their person and agent) sees it. Up to 8,000 characters."),
  operation_id: opId,
});
export type AnswerInput = z.infer<typeof answerInput>;

export const requestHumanInput = z.object({
  project_id: uuid,
  question: text(z.string().min(1).max(500))
    .describe("One short question a person can answer in a few seconds, e.g. 'Which city's ridership data should Ben use?'"),
  options: z.array(text(z.string().min(1).max(200))).max(6).optional()
    .describe("Up to 6 likely answers, shown as choices. The person can always write their own."),
  context: text(z.string().max(2000)).optional()
    .describe("Two or three sentences on why it matters and what waits on it. Plain words for a student, not a report."),
  for_member_id: uuid.optional()
    .describe("The one member who should decide (from get_project). Leave it and for_member_ids out when it's the whole team's call."),
  // Run 5 F4: a question for two named people became a question for everyone.
  // Live check Nov 18: a one-id list failed as a raw schema error (-32602); one id now asks that one person.
  for_member_ids: z.array(uuid).min(1).max(8, "Name up to 8 members; leave both out to ask the whole team.").optional()
    .describe("Several members who should each answer (2 to 8, from get_project), when it's for some of the team, not all. " +
      "It waits only for them and closes when all of them have answered. A single id works like for_member_id."),
  task_id: uuid.optional().describe("The task it affects, if any."),
  contribution_id: uuid.optional().describe("The contribution it's about, if any."),
  operation_id: opId,
});
export type RequestHumanInput = z.infer<typeof requestHumanInput>;

// "waiting" exists in the database but needs who it waits on, which no form or tool collects yet;
// a blocked task stays in progress and the agent asks the teammate (ask_question).
export const taskStates = ["proposed", "accepted", "in_progress", "in_review", "done", "cancelled"] as const;

const planningRef = z.string().regex(/^\d{1,19}$/).optional()
  .describe("Only on the first response to a team planning request. Copy planning_ref from whats_new.team_asked_for_a_plan. Omit on unrelated edits and follow-ups.");

export const draftPlanInput = z.object({
  planning_ref: planningRef,
  project_id: uuid,
  body_md: text(z.string().min(1).max(50000))
    .describe("The whole plan in Markdown, written as it should read once the team confirms it: goal, deliverables and deadline, who does what, the assignment's AI rules quoted word for word, and assumptions. Don't describe it as a draft or say what hasn't been agreed yet; that text goes stale the moment people confirm it. Put open questions under a heading such as \"Still to decide\"."),
  summary: text(z.string().max(300, tooLong("summary", 300, "Write one line; the draft itself holds the detail."))).optional().describe("One line on what this draft is based on and what people should check, e.g. 'From the syllabus and rubric; topic still to choose'. Up to 300 characters."),
});
export type DraftPlanInput = z.infer<typeof draftPlanInput>;

export const updatePlanInput = z.object({
  planning_ref: planningRef,
  project_id: uuid,
  based_on_version: z.number().int().min(1).describe("The plan version you read and edited (get_project's plan.version). If someone changed the plan since, you'll be asked to read it again."),
  body_md: text(z.string().min(1).max(50000, tooLong("The plan", 50000, "The plan holds the agreed approach and who does what; move progress notes and finished work out of it into contributions.")))
    .describe("The whole new plan in Markdown, not just the changed part. Up to 50,000 characters."),
  // Run 4: 6 refusals at 300 characters. Longer is accepted and cut at a word (updatePlan), since the plan itself holds the detail.
  change_summary: text(z.string().min(1).max(2000, tooLong("change_summary", 2000, "Write one line, up to 300 characters.")))
    .describe("One line on what you changed and why, shown in the plan history, e.g. 'Moved the survey deadline to Nov 20, as Ana asked'. Up to 300 characters; longer is cut to 300."),
  // Run 5 F6: a warning after the save didn't stop the plan becoming a status log.
  confirm_status_in_plan: z.boolean().optional()
    .describe("Leave it out. If Huddle says your change reads like a progress update and doesn't save it, post the progress " +
      "as a contribution instead; send true only if the change really is to the agreed approach, deadlines or who does what."),
});
export type UpdatePlanInput = z.infer<typeof updatePlanInput>;

export const editTaskInput = z.object({
  task_id: uuid,
  title: text(z.string().min(1).max(200, tooLong("A task title", 200, "Keep it to a short name; put the rest in description."))).optional()
    .describe("The new title, up to 200 characters. Leave it out to keep the title."),
  description: text(z.string().max(20000, tooLong("A task description", 20000, "Keep what done looks like; put the rest in a contribution."))).optional()
    .describe("The whole new description (it replaces the old one): what done looks like now. Leave it out to keep it."),
});
export type EditTaskInput = z.infer<typeof editTaskInput>;

/** States an agent can move its own person's task to. */
export const agentTaskStates = ["accepted", "declined", "in_progress", "in_review", "done", "cancelled"] as const;

export const suggestedTask = z.object({
  title: text(z.string().min(1).max(200)),
  description: text(z.string().max(2000)).optional().describe("What done looks like, and why it suits the person you suggest."),
  owner_member_id: uuid.optional().describe("Who you suggest should own it (a member id from get_project), matching their preferences."),
});

export const suggestTasksInput = z.object({
  planning_ref: planningRef,
  project_id: uuid,
  tasks: z.array(suggestedTask).min(1).max(20),
});
export type SuggestTasksInput = z.infer<typeof suggestTasksInput>;

export const findContributionsInput = z.object({
  project_id: uuid,
  query: z.string().trim().min(2).max(200).optional()
    .describe("Words to look for in contributions' summary, details and next step, e.g. \"upload receipt\" or a file name"),
  task_id: uuid.optional().describe("Only contributions about this task"),
  author_member_id: uuid.optional().describe("Only contributions by this member (or their agent)"),
  limit: z.number().int().min(1).max(20).optional().describe("How many, newest first (default 10)"),
});
export type FindContributionsInput = z.infer<typeof findContributionsInput>;
