import type { T3Thread } from "../../lib/commands/t3";

/** What is said of each, the most pressing first. */
const WORDS: [T3Thread["state"], string][] = [
  ["permission", "Needs your permission"],
  ["question", "Has a question"],
  ["failed", "Stopped"],
  ["done", "Finished"],
];

/**
 * The conversations worth speaking of after a change: one that has come to an end, or that
 * waits for the person. The first list after a start is where things stand, not news.
 */
export function newsOf(before: readonly T3Thread[], now: readonly T3Thread[]): T3Thread[] {
  const was = new Map(before.map((thread) => [thread.id, thread.state]));
  const rank = (thread: T3Thread) => WORDS.findIndex(([state]) => state === thread.state);
  return now
    .filter((thread) => {
      const old = was.get(thread.id);
      if (old === undefined || old === thread.state || rank(thread) < 0) return false;
      const ended = thread.state === "failed" || thread.state === "done";
      // Read there already, or put away.
      return !ended || (thread.unread && !thread.settled);
    })
    .sort((a, b) => rank(a) - rank(b));
}

export function wording(news: readonly T3Thread[]): string {
  const [only] = news;
  if (only && news.length === 1) {
    return `${WORDS.find(([state]) => state === only.state)?.[1]}: ${only.title}`;
  }
  const finished = news.every((thread) => thread.state === "done");
  return `${news.length} conversations in Build ${finished ? "finished" : "finished or need you"}`;
}
