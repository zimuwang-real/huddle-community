export type ErrorCode =
  | "unauthorized" | "not_member" | "not_found" | "forbidden"
  | "conflict" | "invalid" | "rate_limited";

export class HuddleError extends Error {
  constructor(public code: ErrorCode, message: string) {
    super(message);
    this.name = "HuddleError";
  }
}

/**
 * Turn database errors into errors people and agents can act on. A message our own functions
 * raised (RAISE EXCEPTION, with its hint if any) is written for them, so it's passed on whatever
 * its code (run 5 F8: "only whole-team decisions close early" reached the agent as "Some input
 * was missing, too long or malformed"). Postgres's own messages (constraint names, row-level
 * security, type errors) aren't, and get the generic text.
 */
export function toHuddleError(e: unknown): HuddleError {
  if (e instanceof HuddleError) return e;
  const err = e as { code?: string; message?: string; hint?: string; routine?: string };
  const raised = err?.routine === "exec_stmt_raise" && err.message && !err.message.includes("row-level security")
    ? sentence(err.message, err.hint) : undefined;
  switch (err?.code) {
    case "42501": return new HuddleError("forbidden", raised ?? friendly(err.message, "You don't have permission to do that."));
    case "P0002": return new HuddleError("not_found", raised ?? friendly(err.message, "Not found."));
    case "HU409": return new HuddleError("conflict", raised ?? friendly(err.message, "Someone changed it at the same time. Read it again and retry."));
    case "23505": return new HuddleError("conflict", raised ?? "That already exists.");
    case "23503": return new HuddleError("invalid", raised ?? "It refers to something that isn't in this project.");
    case "23514":
    case "22P02":
    case "22001": return new HuddleError("invalid", raised ?? "Some input was missing, too long or malformed.");
    default: return new HuddleError("invalid", raised ?? "Something went wrong. Please try again.");
  }
}

/** The raised message as written, with its hint if there is one. */
function sentence(message: string, hint?: string) {
  return hint ? `${message.trim()} ${hint.trim()}` : message.trim();
}

function friendly(message: string | undefined, fallback: string) {
  // RLS violations read like "new row violates row-level security policy ..."
  if (!message || message.includes("row-level security")) return fallback;
  return message;
}
