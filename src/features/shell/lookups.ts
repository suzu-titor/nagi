/** What a conversation does when it belongs to a research that looks things up on its own. */
import type { Handoff } from "../../lib/commands/handoffs";
import type { ThreadSummary } from "../../lib/contracts";
import { handoffs } from "../handoff/state";
import { isWorking, type ThreadState, threadState } from "./threads";

/** The last one that worked in this conversation. */
export const lookupIn = (threadId: string): Handoff | undefined =>
  handoffs.findLast((h) => h.kind === "research" && h.threadId === threadId);

/**
 * A research searches and reads between its replies, when no agent runs, and it can fail
 * although every reply went well. Whatever was asked there later speaks for itself again.
 */
export function workState(t: ThreadSummary): ThreadState {
  const state = threadState(t, null);
  const lookup = lookupIn(t.id);
  if (!lookup || isWorking(state)) return state;
  if (lookup.state === "working") return "working";
  if (lookup.state === "done" || t.activeAt > (lookup.detail.endedAt ?? Infinity)) return state;
  return lookup.state;
}
