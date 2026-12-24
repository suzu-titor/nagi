import type { ThreadContent, ThreadSummary } from "../../lib/contracts";

export type ThreadWord = "Waiting for you" | "Working" | "Changes to review" | "Stopped";

/** Every run in the open conversation, helpers' included. */
const allRuns = (open: ThreadContent) => [...open.runs, ...open.helpers.flatMap((h) => h.runs)];

/** Permission requests that wait for an answer. */
export function waitingCount(open: ThreadContent | null): number {
  if (!open) return 0;
  return allRuns(open)
    .filter((r) => r.state === "waiting")
    .reduce((n, r) => n + r.approvals.filter((a) => a.answer === null).length, 0);
}

/**
 * The one word a conversation needs in the list, if any. The open conversation
 * knows about its helpers, so it is read from what is on screen.
 */
export function threadWord(summary: ThreadSummary, open: ThreadContent | null): ThreadWord | null {
  const here = open?.thread.id === summary.id ? allRuns(open) : null;
  const some = (...states: string[]) =>
    here ? here.some((r) => states.includes(r.state)) : states.includes(summary.state ?? "");
  if (some("waiting")) return "Waiting for you";
  if (some("running", "queued")) return "Working";
  if (summary.reviewOpen) return "Changes to review";
  return summary.state === "failed" || summary.state === "interrupted" ? "Stopped" : null;
}

/** Why a conversation cannot be deleted yet, or null when it can. */
export function keepReason(word: ThreadWord | null): string | null {
  if (word === "Working" || word === "Waiting for you") {
    return "Stop the reply first, then delete the conversation.";
  }
  return word === "Changes to review"
    ? "Decide on the proposed changes first, then delete the conversation."
    : null;
}
