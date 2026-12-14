// Task states in words, for the page and for agents' replies. A handed-over task keeps its state
// (live two-person check, Nov 18, F3: a task went to Taylor "In review" and nothing said so).

export const TASK_STATE_LABEL: Record<string, string> = {
  proposed: "Proposed", accepted: "Accepted", in_progress: "In progress", waiting: "Waiting",
  in_review: "In review", done: "Done", cancelled: "Cancelled", declined: "Declined",
};

/** What taking over a task in this state means for the person who takes it. */
const STATE_MEANING: Record<string, string> = {
  proposed: "nobody has agreed to do it yet",
  accepted: "nobody has started it yet",
  in_progress: "work on it has started, so continue from where it is",
  waiting: "it's waiting on something; check what before starting",
  in_review: "the work is done and waiting for review",
  done: "it's already done",
  cancelled: "it was cancelled",
  declined: "it was declined",
};

/** "In review: the work is done and waiting for review." */
export function taskStateNote(state: string) {
  const label = TASK_STATE_LABEL[state] ?? state;
  const meaning = STATE_MEANING[state];
  return meaning ? `${label}: ${meaning}.` : `${label}.`;
}
